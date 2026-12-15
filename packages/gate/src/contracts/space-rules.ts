import { canonicalJson } from "@outer/utils/canonical-json"
import { SpaceCallableAdmissionPolicySchema } from "@outer/gate/contracts/callable-admission"
import {
  placeKey,
  PlaceIdSchema,
  PlaceFolderModeSchema,
} from "@outer/gate/contracts/place"
import {
  SpaceToolServersOffSchema,
  SpaceVmCountSchema,
  SpaceVmDiskBytesSchema,
  PlaceGpuIdSchema,
  SpaceVmSizeSchema,
} from "@outer/gate/contracts/place-requirements"
import { ExecutionNetworkPostureSchema } from "@outer/gate/contracts/execution-host"
import { SpaceExecutionDefaultsSchema } from "@outer/gate/contracts/execution-selection"
import { ExecutionPreparationRecipesSchema } from "@outer/gate/contracts/effort"
import { FolderInstructionsMaxBytesSchema } from "@outer/gate/contracts/folder-instructions"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  SpacePluginComputerSchema,
  SpacePluginGrantsSchema,
  type SpacePluginComputer,
  type SpacePluginGrants,
} from "@outer/gate/contracts/plugin-folders"
import { outerServiceNamesProblem } from "@outer/gate/contracts/private-network"
import {
  DEFAULT_SPACE_RETENTION_POLICY,
  SpaceRetentionPolicySchema,
  type SpaceRetentionPolicy,
} from "@outer/gate/contracts/retention"
import { SpaceVmSetupScriptSchema } from "@outer/gate/contracts/vm-setup"
import {
  clampManagedChoice,
  type DeclaredPlaceSettings,
  declaredSpacePermission,
  effectiveWebAccess,
  PlaceWebAccessSchema,
  type ManagedPermissionCap,
  SpaceCommandRuleSchema,
  SpacePermissionChoiceSchema,
  type SpacePermissionSettings,
  WhoMayRunSchema,
} from "@outer/gate/contracts/space-place-permission"
import {
  McpServerDefinitionSchema,
  mcpServerDefinitionRefusal,
} from "@outer/gate/contracts/account-settings"
import {
  RecordedSpaceDeclarationsSchema,
  SpaceDeclarationRefSchema,
  SpaceDeclarationRefsSchema,
  SpaceDeclarationsSchema,
} from "@outer/gate/contracts/space-declaration"
import { Effect, Schema, SchemaGetter, Struct } from "effect"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { FolderSkillDirectorySchema } from "@outer/gate/contracts/prepared-skill"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "./common.js"
import { EvidenceVisibilitySchema } from "#evidence-visibility.js"
import { CallableConsequenceSchema } from "./routing.js"
import {
  type SpaceEnvironmentEvidencePolicy,
  SpaceEnvironmentEvidencePolicySchema,
} from "./space-environment.js"
import {
  SpaceModelDescriptorSchema,
  SpacePolicySelectionSchema,
} from "./spaces.js"

export const SPACE_RULES_PATH = ".outer/space.json" as const
export const SPACE_INSTRUCTIONS_PATH = ".outer/instructions.md" as const
export const SPACE_RULES_DIRECTORY = ".outer/rules/" as const
export const SPACE_PLUGIN_FILES_DIRECTORY = ".outer/plugins/" as const

export function spacePluginFilePath(pluginId: string, file: string) {
  return `${SPACE_PLUGIN_FILES_DIRECTORY}${pluginId}/${file}`
}

const SPACE_FOLDER_DIRECTORY = ".outer"
const PROTECTED_SPACE_FOLDER_NAMES = [
  "space.json",
  "instructions.md",
  "rules",
  "plugins",
]

export function spaceFolderNamesFoldOn(platform: string) {
  return platform === "darwin" || platform === "win32"
}

function foldedSpaceFolderName(name: string) {
  return name.normalize("NFC").toUpperCase().toLowerCase()
}

export function protectedSpaceFolderSpelling(path: string) {
  const [directory, name, ...rest] = path.split("/")
  if (
    directory === undefined ||
    foldedSpaceFolderName(directory) !== SPACE_FOLDER_DIRECTORY
  )
    return path
  if (name === undefined) return SPACE_FOLDER_DIRECTORY
  const folded = foldedSpaceFolderName(name)
  return PROTECTED_SPACE_FOLDER_NAMES.includes(folded)
    ? [SPACE_FOLDER_DIRECTORY, folded, ...rest].join("/")
    : path
}

export function isProtectedSpaceFolderPath(path: string) {
  return (
    path === SPACE_RULES_PATH ||
    path === SPACE_INSTRUCTIONS_PATH ||
    path.startsWith(SPACE_RULES_DIRECTORY) ||
    path.startsWith(SPACE_PLUGIN_FILES_DIRECTORY)
  )
}

export const SpaceInstructionsSchema = Schema.Struct({
  spaceSlug: GatewayNonEmptyStringSchema,
  instructions: Schema.NullOr(Schema.String),
  rulesVersionId: GatewayNonEmptyStringSchema,
  pending: Schema.optional(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "The Space's instructions: .outer/instructions.md in the Space's folder, read at the Space's current rules version. pending says where a change went when it was sent to the computer holding the Space's rules and has not reached this computer yet.",
})
export type SpaceInstructions = Schema.Schema.Type<
  typeof SpaceInstructionsSchema
>

export const SpaceDocumentsContributionSchema = Schema.Struct({
  directory: GatewayNonEmptyStringSchema.check(
    Schema.makeFilter((directory) =>
      directory.endsWith("/") &&
      !directory.startsWith("/") &&
      !directory.split("/").includes("..")
        ? undefined
        : "A documents folder is a relative path inside the Space folder that ends with /.",
    ),
  ),
}).annotate({
  description:
    "A plugin's Space documents: the folder in the Space whose .md files people read as the Space's documents.",
})
export type SpaceDocumentsContribution = Schema.Schema.Type<
  typeof SpaceDocumentsContributionSchema
>

export const SpaceDocumentSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema,
  content: Schema.String,
  updatedAt: GatewayNonEmptyStringSchema,
  updatedByTaskId: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "One Markdown document of the Space: a .md file in the documents folder, by its path inside that folder. index.md is the Space's main document; plan/benchmarks.md is a document inside plan.md. updatedAt and updatedByTaskId name the folder version that last changed the file, or the oldest recent version read when the change is older.",
})
export type SpaceDocument = Schema.Schema.Type<typeof SpaceDocumentSchema>

export const SpaceDocumentPersonSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  name: Schema.NullOr(GatewayNonEmptyStringSchema),
  isViewer: Schema.Boolean,
}).annotate({
  description:
    "A person who reads the Space, with the name their account gives, so a document's @name mention can be matched to them.",
})
export type SpaceDocumentPerson = Schema.Schema.Type<
  typeof SpaceDocumentPersonSchema
>

export const SpaceDocumentAssetSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema,
  mediaType: GatewayNonEmptyStringSchema,
  digest: GatewayNonEmptyStringSchema,
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).annotate({
  description:
    "An image file in the documents folder, by its path inside that folder, that a document can show with a relative Markdown image such as ![Otto](assets/otto.png). digest names its content, so a reader fetches it again only when it changes.",
})
export type SpaceDocumentAsset = Schema.Schema.Type<
  typeof SpaceDocumentAssetSchema
>

export const SpaceDocumentAssetContentSchema = Schema.Struct({
  ...SpaceDocumentAssetSchema.fields,
  dataBase64: Schema.String,
}).annotate({
  description:
    "One image file of the Space's documents at the current version of its folder, with its bytes in base64.",
})
export type SpaceDocumentAssetContent = Schema.Schema.Type<
  typeof SpaceDocumentAssetContentSchema
>

export const SpaceDocumentsSchema = Schema.Struct({
  spaceSlug: GatewayNonEmptyStringSchema,
  enabled: Schema.Boolean,
  directory: Schema.NullOr(GatewayNonEmptyStringSchema),
  versionId: Schema.NullOr(GatewayNonEmptyStringSchema),
  taskId: Schema.optional(Schema.NullOr(GatewayNonEmptyStringSchema)),
  documents: Schema.Array(SpaceDocumentSchema),
  assets: Schema.Array(SpaceDocumentAssetSchema),
  people: Schema.Array(SpaceDocumentPersonSchema),
}).annotate({
  description:
    "The Space's documents at the current version of its folder, when a plugin on in the Space declares a documents folder. People read them and can also talk directly to the documents plugin's standing conversation Task (taskId) in a side thread; agents update them through the documents tools or Space folder commits.",
})
export type SpaceDocuments = Schema.Schema.Type<typeof SpaceDocumentsSchema>

export const SPACE_VIEW_ICONS = [
  "location",
  "bot",
  "edit",
  "person",
  "sidebar",
  "sidebar-right",
  "plus",
  "minus",
  "moon",
  "bell",
  "keyboard",
  "code",
  "store",
  "grid",
  "laptop",
  "tablet",
  "cloud",
  "chip",
  "search",
  "settings",
  "plugins",
  "spaces",
  "roots",
  "root-list",
  "close",
  "back",
  "chevron",
  "chevron-down",
  "chevron-up",
  "external",
  "check",
  "check-circle",
  "check-circle-filled",
  "stop-circle",
  "stop-circle-filled",
  "copy",
  "clock",
  "alert",
  "running",
  "microphone",
  "phone",
  "phone-end",
  "phone-end-outline",
  "voice",
  "microphone-off",
  "file",
  "folder",
  "folder-filled",
  "image",
  "link",
  "terminal",
  "branch",
  "publish",
  "archive",
  "reply",
  "quote",
  "forward",
  "react",
  "lock",
  "eye",
  "eye-off",
  "activity",
  "goal",
  "bolt",
  "filter",
  "send",
  "more",
  "return",
  "computers",
  "arrow-down",
  "arrow-right",
  "download",
  "camera",
  "inspect",
  "refresh",
  "select",
  "trash",
] as const

export const SpaceViewIconSchema = Schema.Literals(SPACE_VIEW_ICONS).annotate({
  description: "An icon from the app's icon set, shown on the view's pill.",
})
export type SpaceViewIcon = Schema.Schema.Type<typeof SpaceViewIconSchema>

const insidePluginData = (path: string) =>
  !path.startsWith("/") &&
  path
    .split("/")
    .every(
      (part) =>
        part.length > 0 &&
        part !== "." &&
        part !== ".." &&
        !part.includes("\\") &&
        !part.includes("\0"),
    )

export const SPACE_VIEW_PAGE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u

export const SpaceViewPageIdSchema = GatewayNonEmptyStringSchema.check(
  Schema.isPattern(SPACE_VIEW_PAGE_ID_PATTERN),
).annotate({
  description:
    "A page of a plugin's Space view: 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit. The page is the file <pageId>.json in the view's pages folder.",
})

export const SpaceViewContributionSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema.check(
    Schema.makeFilter((path) =>
      path.endsWith(".json") && insidePluginData(path)
        ? undefined
        : "A Space view's file is a relative .json path inside the plugin's own data.",
    ),
  ),
  pages: Schema.optional(
    GatewayNonEmptyStringSchema.check(
      Schema.makeFilter((path) =>
        insidePluginData(path)
          ? undefined
          : "A Space view's pages folder is a relative path inside the plugin's own data.",
      ),
    ),
  ),
  label: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(60)),
  icon: SpaceViewIconSchema,
  description: Schema.optional(
    GatewayNonEmptyStringSchema.check(Schema.isMaxLength(120)),
  ),
}).annotate({
  description:
    "A plugin's live view in a Space: one file in the plugin's own data in that Space, holding an outer.ui-document, opened from a pill in the Space's header with this label and icon. description, when given, says in a line what the view shows, under its title. pages, when given, is a folder in the plugin's own data whose files <pageId>.json are the view's pages, each an outer.ui-document the view's page links open.",
})
export type SpaceViewContribution = Schema.Schema.Type<
  typeof SpaceViewContributionSchema
>

export const SpacePluginViewSummarySchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  icon: SpaceViewIconSchema,
  description: Schema.optional(GatewayNonEmptyStringSchema),
  digest: GatewayNonEmptyStringSchema,
}).annotate({
  description:
    "One plugin's view in the Space whose file holds a document with content now. digest names the file's content, so a reader reads the document again only when it changes.",
})
export type SpacePluginViewSummary = Schema.Schema.Type<
  typeof SpacePluginViewSummarySchema
>

export const SpacePluginViewsSchema = Schema.Struct({
  spaceSlug: GatewayNonEmptyStringSchema,
  views: Schema.Array(SpacePluginViewSummarySchema),
}).annotate({
  description:
    "The views of the plugins on in the Space whose file holds a document with content. A view whose file is missing, empty or holds no document it can show is not listed.",
})
export type SpacePluginViews = Schema.Schema.Type<typeof SpacePluginViewsSchema>

export const SpacePluginViewSchema = Schema.Struct({
  ...SpacePluginViewSummarySchema.fields,
  spaceSlug: GatewayNonEmptyStringSchema,
  document: Schema.Json.annotate({
    description:
      "The view's outer.ui-document as the plugin wrote it, checked to show only: it names no plugin action.",
  }),
}).annotate({
  description: "One plugin's view in the Space with its document.",
})
export type SpacePluginView = Schema.Schema.Type<typeof SpacePluginViewSchema>

export const SpacePluginViewPageSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  icon: SpaceViewIconSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  pageId: SpaceViewPageIdSchema,
  digest: GatewayNonEmptyStringSchema,
  document: Schema.Json.annotate({
    description:
      "The page's outer.ui-document as the plugin wrote it, checked to show only: it names no plugin action.",
  }),
}).annotate({
  description:
    "One page of a plugin's view in the Space with its document. label and icon are the view's; digest names the page file's content.",
})
export type SpacePluginViewPage = Schema.Schema.Type<
  typeof SpacePluginViewPageSchema
>

export const SpaceInstructionsUpdateInputSchema = Schema.Struct({
  instructions: Schema.NullOr(Schema.String),
  baseRulesVersionId: Schema.optional(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "A person's own change to the Space's instructions, committed as a rules change; null removes them. When baseRulesVersionId is given and the rules moved since, the change is refused.",
})
export type SpaceInstructionsUpdateInput = Schema.Schema.Type<
  typeof SpaceInstructionsUpdateInputSchema
>
export const PersonNameSchema = Schema.Struct({
  name: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "What Outer calls the person, from person.name in their account Space's rules; null until they say.",
})
export type PersonName = Schema.Schema.Type<typeof PersonNameSchema>

export const PersonNameUpdateInputSchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
}).annotate({
  description:
    "What the person wants to be called, committed to their account Space's rules as their own change.",
})
export type PersonNameUpdateInput = Schema.Schema.Type<
  typeof PersonNameUpdateInputSchema
>

export const DEFAULT_SPACE_EVIDENCE_POLICY = {
  indexable: true,
  durableReceipts: true,
  visibility: "space",
} as const satisfies SpaceEnvironmentEvidencePolicy

const Text = GatewayNonEmptyStringSchema

const sortedUniqueBy =
  <A>(key: (value: A) => string, message: string) =>
  (values: ReadonlyArray<A>) =>
    values.every(
      (value, index) => index === 0 || key(values[index - 1]!) < key(value),
    )
      ? undefined
      : message

export const SpaceRulesPlaceSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: ComputerIdSchema,
  network: Schema.optional(ExecutionNetworkPostureSchema),
  jobGpu: Schema.optional(PlaceGpuIdSchema),
  vmSize: Schema.optional(SpaceVmSizeSchema),
  vmDiskBytes: Schema.optional(SpaceVmDiskBytesSchema),
  vmCount: Schema.optional(SpaceVmCountSchema),
  setupScript: Schema.optional(SpaceVmSetupScriptSchema),
  folders: Schema.optional(PlaceFolderModeSchema),
  toolServersOff: Schema.optional(SpaceToolServersOffSchema),
})
export type SpaceRulesPlace = Schema.Schema.Type<typeof SpaceRulesPlaceSchema>

export const SpaceRulesPlaceRefSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: Schema.optional(ComputerIdSchema),
  namedAt: Schema.optional(Schema.String).annotate({
    description:
      "When a person made this entry the default by naming its computer. A conversation whose default place was chosen before then takes this one as its default place at its next Attempt; it goes on thinking on the Space's manager computer.",
  }),
})
export type SpaceRulesPlaceRef = Schema.Schema.Type<
  typeof SpaceRulesPlaceRefSchema
>

const SpaceRulesPlaceListSchema = Schema.Array(SpaceRulesPlaceRefSchema).check(
  Schema.makeFilter((values) =>
    new Set(values.map((value) => placeKey(value.placeId, value.computer)))
      .size === values.length
      ? undefined
      : "A Space's place list names each place once.",
  ),
)

export const SpaceRulesPlacesSchema = Schema.Struct({
  attached: Schema.Array(SpaceRulesPlaceSchema).check(
    Schema.makeFilter(
      sortedUniqueBy(
        (value: SpaceRulesPlace) => placeKey(value.placeId, value.computer),
        "Attached places must be sorted and unique by place and computer.",
      ),
    ),
  ),
  agents: Schema.optional(SpaceRulesPlaceListSchema),
  programs: Schema.optional(SpaceRulesPlaceListSchema),
})
export type SpaceRulesPlaces = Schema.Schema.Type<typeof SpaceRulesPlacesSchema>

export const SpaceInboundDelegationSchema = Schema.Literals([
  "auto_accept",
  "member_approval_required",
  "refuse",
])
export type SpaceInboundDelegation = Schema.Schema.Type<
  typeof SpaceInboundDelegationSchema
>

export const SpaceLawRulesSchema = Schema.Struct({
  inboundDelegation: Schema.optional(SpaceInboundDelegationSchema),
  membershipRequired: Schema.optional(Schema.Boolean),
  visibilityCeiling: Schema.optional(EvidenceVisibilitySchema),
})
export type SpaceLawRules = Schema.Schema.Type<typeof SpaceLawRulesSchema>

export const SpaceRulesIntentSchema = Schema.Struct({
  name: Text,
  displayName: Schema.optional(Text),
  description: Schema.optional(Schema.String),
  effects: Schema.optional(Schema.Literals(["read_only", "mutating"])),
  consequence: Schema.optional(CallableConsequenceSchema),
  inputSchema: GatewayRecordSchema,
  outputSchema: Schema.optional(GatewayRecordSchema),
  chrome: Schema.optional(
    Schema.Struct({
      icon: Schema.optional(Text),
      title: Schema.optional(Text),
      subtitle: Schema.optional(Text),
    }),
  ),
  target: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("thread"),
      promptTemplate: Text,
      titleTemplate: Schema.optional(Text),
      threadPolicy: Schema.optional(Text),
    }),
    Schema.Struct({
      kind: Schema.Literal("workflow"),
      workflowId: Text,
      inputTemplate: Schema.optional(GatewayRecordSchema),
    }),
  ]),
  metadata: Schema.optional(GatewayRecordSchema),
})
export type SpaceRulesIntent = Schema.Schema.Type<typeof SpaceRulesIntentSchema>

export const SpaceRulesMcpServerSchema = Schema.Struct({
  serverId: Text,
  enabled: Schema.optional(Schema.Boolean),
  settings: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  server: Schema.optional(McpServerDefinitionSchema),
})
  .annotate({
    description:
      "An MCP server in this Space. A line naming one of the person's own servers, from mcp.json in their account Space, turns it on here; it is off in every Space without a line. A line with server defines the Space's own server, whose secrets the Space's custody holds. enabled: false turns a server off here, a plugin's included.",
  })
  .check(
    Schema.makeFilter((line) =>
      line.server === undefined
        ? undefined
        : mcpServerDefinitionRefusal(line.server),
    ),
  )
export type SpaceRulesMcpServer = Schema.Schema.Type<
  typeof SpaceRulesMcpServerSchema
>

const ProviderOverrideSchema = Schema.NullOr(Text)

export const SpaceRulesRuntimeSchema = Schema.Struct({
  accessRoots: Schema.optional(
    Schema.Array(
      Schema.Struct({
        hostPath: Text,
        targetPath: Schema.optional(Text),
        readonly: Schema.optional(Schema.Boolean),
        permissionPattern: Schema.optional(Text),
      }),
    ),
  ),
  model: Schema.optional(
    Schema.Union([Schema.String, SpaceModelDescriptorSchema]),
  ),
  modelBindings: Schema.optional(Schema.Array(SpaceModelDescriptorSchema)),
  processorId: Schema.optional(ProviderOverrideSchema),
  processors: Schema.optional(Schema.Array(Text)),
  evidenceSearchProviderId: Schema.optional(ProviderOverrideSchema),
  evidenceSearchProviders: Schema.optional(Schema.Array(Text)),
  workspaceProviderId: Schema.optional(ProviderOverrideSchema),
  workspaceProviders: Schema.optional(Schema.Array(Text)),
  executionSurfaces: Schema.optional(Schema.Array(Text)),
  workingDirectory: Schema.optional(Schema.String),
})
export type SpaceRulesRuntime = Schema.Schema.Type<
  typeof SpaceRulesRuntimeSchema
>

export const SpaceRulesPoliciesSchema = Schema.Struct({
  callableAdmission: Schema.optional(SpaceCallableAdmissionPolicySchema),
  executionDefaults: Schema.optional(SpaceExecutionDefaultsSchema),
  skills: Schema.optional(SpacePolicySelectionSchema),
  defaultEvidencePolicy: Schema.optional(SpaceEnvironmentEvidencePolicySchema),
})
export type SpaceRulesPolicies = Schema.Schema.Type<
  typeof SpaceRulesPoliciesSchema
>

export const SpaceRulesDictationSchema = Schema.Struct({
  model: Schema.optional(Text),
  words: Schema.optional(Schema.Array(Text)),
}).annotate({
  description:
    "Dictation in this Space: the transcription model and the names and jargon passed to the transcription model as a hint, each overriding the speaker's account default.",
})
export type SpaceRulesDictation = Schema.Schema.Type<
  typeof SpaceRulesDictationSchema
>

export const SpaceRulesCallsSchema = Schema.Struct({
  record: Schema.optional(Schema.Boolean),
}).annotate({
  description:
    "Voice calls in this Space. With record on, the device keeps a call's audio and uploads it as a file into the call's root Task; otherwise no audio is kept.",
})
export type SpaceRulesCalls = Schema.Schema.Type<typeof SpaceRulesCallsSchema>

const SpaceRulesFolderInstructionsSchema = Schema.Struct({
  maxBytes: Schema.optional(FolderInstructionsMaxBytesSchema),
}).annotate({
  description:
    "What this Space's Tasks are given of a Folder's AGENTS.md files. maxBytes is how many bytes of them a Task is given at a time, from 0 to 262144; absent is 32768, and 0 gives it none. What does not fit is left out, and the Task is told which bytes and headings those are.",
})

const SpaceRulesIdleCompactionSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
}).annotate({
  description:
    "How the Space's standing conversation is compacted between turns, and no other Task: when its last request carried more than 200000 input tokens, or 60% of its model's context window when that is less, its own harness compacts its session in the background shortly before that request's prompt cache runs out, so a person writing in it never waits for it. enabled false leaves it to its harness, which compacts it when its context fills; absent is on. Every other Task compacts when its next turn arrives after its cache has run out, unless its own idle compaction mode says otherwise.",
})

const emptyArray = <S extends Schema.Top>(schema: S) =>
  Schema.Array(schema).pipe(Schema.withDecodingDefault(Effect.succeed([])))

export const SpacePlacePermissionSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: ComputerIdSchema,
  choice: Schema.optional(SpacePermissionChoiceSchema),
  commandRules: emptyArray(SpaceCommandRuleSchema),
  webAccess: Schema.optional(PlaceWebAccessSchema),
  whoMayRun: Schema.optional(WhoMayRunSchema),
}).annotate({
  description:
    "The permission choice, command rules, web access and who may run work for one place of this Space's list, on the computer named by computer. Anyone who may edit the Space may narrow them; only the place's owner may widen them, and letting everyone in the Space run work there is a widening. What an entry leaves out, or a place with no entry, its plugin declares: a place that declares no choice asks for approval, one that declares no web access has it on, with command network, and every place runs only its owner's work.",
})
export type SpacePlacePermission = Schema.Schema.Type<
  typeof SpacePlacePermissionSchema
>

const SpacePlacePermissionsSchema = emptyArray(
  SpacePlacePermissionSchema,
).check(
  Schema.makeFilter((entries: ReadonlyArray<SpacePlacePermission>) =>
    new Set(entries.map((entry) => placeKey(entry.placeId, entry.computer)))
      .size === entries.length
      ? undefined
      : "A Space sets each place's permissions once.",
  ),
)

export function spacePlacePermission(input: {
  readonly rules: Pick<SpaceRules, "permissions"> | null
  readonly placeId: string
  readonly computer: string
  readonly declared: DeclaredPlaceSettings | undefined
  readonly cap?: ManagedPermissionCap | undefined
}): SpacePermissionSettings {
  const entry = input.rules?.permissions.find(
    (candidate) =>
      candidate.placeId === input.placeId &&
      candidate.computer === input.computer,
  )
  const declared = declaredSpacePermission(input.declared)
  const settings =
    entry === undefined
      ? declared
      : {
          choice: entry.choice ?? declared.choice,
          commandRules: entry.commandRules,
          webAccess:
            entry.webAccess === undefined
              ? declared.webAccess
              : effectiveWebAccess(entry.webAccess),
          whoMayRun: entry.whoMayRun ?? declared.whoMayRun,
        }
  const cap = input.cap
  if (cap === undefined) return settings
  const enabled = settings.webAccess.enabled && cap.webAccess !== false
  return {
    ...settings,
    choice: clampManagedChoice(settings.choice, cap.maxChoice),
    webAccess: {
      enabled,
      commandNetwork:
        enabled &&
        settings.webAccess.commandNetwork &&
        cap.commandNetwork !== false,
    },
  }
}

const PortSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
)

export const SpaceComputerPortsSchema = Schema.Struct({
  computer: ComputerIdSchema,
  ports: Schema.Array(PortSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
    Schema.makeFilter((ports) =>
      new Set(ports).size === ports.length
        ? undefined
        : "A computer lists each port once.",
    ),
  ),
  names: Schema.optional(
    Schema.Record(Schema.String, PortSchema).annotate({
      description:
        "Names for listed ports, such as db for 5432. A Task on any of the people's computers reaches a named service at <name>.outer:<port>. A name only names a listed port; it lists nothing.",
    }),
  ),
})
  .check(
    Schema.makeFilter((computer) => outerServiceNamesProblem(computer.names)),
    Schema.makeFilter((computer) => {
      const unlisted = Object.entries(computer.names ?? {}).filter(
        ([, port]) => !computer.ports.includes(port),
      )
      return unlisted.length === 0
        ? undefined
        : `A name names a listed port: ${unlisted
            .map(
              ([name, port]) => `${name} is port ${port}, which is not listed`,
            )
            .join("; ")}.`
    }),
  )
  .annotate({
    description:
      "Services on one of the people's own computers that this Space's places may reach, each by the computer's id and an explicit localhost port, and optionally by a name. A Task on any of the people's computers reaches one at <name>.outer:<port> or <computer>.outer:<port>, the computer's name in lowercase letters, digits and dashes, or at host.outer.internal:<port> for the computer its place runs on. Only the computer's owner may add its ports; anyone who may edit the Space may remove them.",
  })
export type SpaceComputerPorts = Schema.Schema.Type<
  typeof SpaceComputerPortsSchema
>

export const SpaceRulesPrivateNetworkSchema = Schema.Struct({
  computers: Schema.Array(SpaceComputerPortsSchema).check(
    Schema.isMaxLength(32),
    Schema.makeFilter((computers) =>
      new Set(computers.map((computer) => computer.computer)).size ===
      computers.length
        ? undefined
        : "A Space lists each computer once.",
    ),
    Schema.makeFilter((computers) => {
      const names = computers.flatMap((computer) =>
        Object.keys(computer.names ?? {}),
      )
      const repeated = names.filter(
        (name, index) => names.indexOf(name) !== index,
      )
      return repeated.length === 0
        ? undefined
        : `A Space names each service once; ${[...new Set(repeated)].join(", ")} names more than one.`
    }),
  ),
}).annotate({
  description:
    "What this Space's places may reach on the people's own computers, beside web access and who may run work there. Nothing is reachable until a computer's owner lists its ports.",
})
export type SpaceRulesPrivateNetwork = Schema.Schema.Type<
  typeof SpaceRulesPrivateNetworkSchema
>

export const ACCOUNT_SPACE_SLUG = "account" as const

export function isAccountSpace(space: { readonly slug: string }) {
  return space.slug === ACCOUNT_SPACE_SLUG
}

const ACCOUNT_SPACE_ID_PREFIX = "account-space:"

export function accountSpaceIdOf(owner: {
  readonly contextIdentityId: string
}) {
  return `${ACCOUNT_SPACE_ID_PREFIX}${owner.contextIdentityId}`
}

export function isAccountSpaceId(spaceId: string) {
  return spaceId.startsWith(ACCOUNT_SPACE_ID_PREFIX)
}

export { SpacePluginComputerSchema, SpacePluginGrantsSchema }
export type { SpacePluginComputer, SpacePluginGrants }

export const SpacePluginEditedCopySchema = Schema.Struct({
  folder: Text,
  version: Text,
  checksum: GatewayContentAddressSchema,
}).annotate({
  description:
    "The Task-edited copy of a plugin this Space runs in place of the build installed on its computers: the copy's Folder, the approved version and that version's checksum. Updates leave it alone.",
})
export type SpacePluginEditedCopy = Schema.Schema.Type<
  typeof SpacePluginEditedCopySchema
>

export const SpacePluginPinSchema = Schema.Struct({
  id: Text,
  edited: Schema.optional(SpacePluginEditedCopySchema),
  folder: Schema.optional(Text).annotate({
    description:
      "Written by older versions of Outer, which named a build here, and read only to carry a Task-edited copy forward. Nothing writes it now.",
  }),
  version: Schema.optional(Text).annotate({
    description:
      "Written by older versions of Outer, read only to carry a Task-edited copy forward. Nothing writes it now.",
  }),
  checksum: Schema.optional(GatewayContentAddressSchema).annotate({
    description:
      "Written by older versions of Outer, read only to carry a Task-edited copy forward. Nothing writes it now.",
  }),
  computers: Schema.optional(Schema.Array(SpacePluginComputerSchema)),
  setupComputers: Schema.optional(
    Schema.Union([
      Schema.Literal("every"),
      Schema.Array(ComputerIdSchema),
    ]).annotate({
      description:
        "Written by older versions of Outer on an account's line. A person's setup choice is now in settings.json.",
    }),
  ),
  grants: Schema.optional(SpacePluginGrantsSchema),
  options: Schema.optional(GatewayRecordSchema),
  account: Schema.optional(
    Text.annotate({
      description:
        "Which of the Space owner's accounts of this plugin the Space's Tasks use, by the account's login at its service, such as a GitHub login. Only the Space's owner sets it. Without it, a Space of one person uses that person's default account, and a shared Space uses none.",
    }),
  ),
  providers: Schema.optional(Schema.Record(Text, Schema.Boolean)),
}).annotate({
  description:
    "One plugin this Space uses, by its id. Each computer runs the build it has installed for that id, unless edited names a Task-edited copy. A line that names computers loads only on those computers. options are the plugin's settings for this Space and account the account its Tasks use; only the Space's owner sets either. providers turns single providers of the plugin on or off over their own defaults.",
})
export type SpacePluginPin = Schema.Schema.Type<typeof SpacePluginPinSchema>

const SpacePluginPinsSchema = emptyArray(SpacePluginPinSchema).check(
  Schema.makeFilter((pins: ReadonlyArray<SpacePluginPin>) =>
    new Set(pins.map((pin) => pin.id)).size === pins.length
      ? undefined
      : "A Space pins each plugin once.",
  ),
)

export const SpaceRulesSchema = Schema.Struct({
  $schema: Schema.optional(Schema.String),
  name: Text,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  person: Schema.optional(
    Schema.Struct({ name: Text }).annotate({
      description: "In the person's account Space only: what Outer calls them.",
    }),
  ),
  avatar: Schema.optional(Schema.NullOr(Schema.String)),
  color: Schema.optional(Schema.NullOr(Schema.String)),
  places: Schema.optional(SpaceRulesPlacesSchema),
  folders: Schema.optional(
    Schema.Array(
      Schema.Struct({
        folderId: SpaceFolderIdSchema,
        skills: Schema.optional(
          Schema.Struct({
            directory: FolderSkillDirectorySchema,
          }).annotate({
            description:
              "Serve skill packages from this directory in the attached file-tree Folder. Use . for its root. Each immediate child containing SKILL.md is a skill; an Attempt reads its admitted Folder version.",
          }),
        ),
      }),
    ).check(
      Schema.makeFilter((folders) =>
        new Set(folders.map((folder) => folder.folderId)).size ===
        folders.length
          ? undefined
          : "A Space attaches each Folder once.",
      ),
    ),
  ),
  folderPrewarm: Schema.optional(
    Schema.Array(
      Schema.Struct({
        folderId: SpaceFolderIdSchema,
        prewarm: Schema.Boolean,
      }),
    )
      .check(
        Schema.makeFilter((settings) =>
          new Set(settings.map((setting) => setting.folderId)).size ===
          settings.length
            ? undefined
            : "A Space sets each Folder's prewarm once.",
        ),
      )
      .annotate({
        description:
          "Whether each Folder attached to the Space is put into the Space's VMs ahead of its Tasks, so a checkout there sends only what changed since. A Folder not listed is prewarmed when it was attached by hand and not when it is the Space's own folder.",
      }),
  ),
  folderPrewarmPlaces: Schema.optional(
    Schema.Array(
      Schema.Struct({
        folderId: SpaceFolderIdSchema,
        placeId: PlaceIdSchema,
        computer: ComputerIdSchema,
        prewarm: Schema.Boolean,
      }),
    )
      .check(
        Schema.makeFilter((settings) =>
          new Set(
            settings.map(
              (setting) =>
                `${setting.folderId}\u0000${placeKey(setting.placeId, setting.computer)}`,
            ),
          ).size === settings.length
            ? undefined
            : "A Space sets each Folder and place's prewarm once.",
        ),
      )
      .annotate({
        description:
          "Per-place prewarm overrides for Folders in this Space. Confined places (VMs and sandboxed local computer) follow the Folder's default (on for attached Folders and Space Folders with .outer/prewarm.sh); unconfined places such as local-computer start off and prewarm only when explicitly enabled here.",
      }),
  ),
  law: Schema.optional(SpaceLawRulesSchema),
  settings: GatewayRecordSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  intents: emptyArray(SpaceRulesIntentSchema),
  mcpServers: emptyArray(SpaceRulesMcpServerSchema),
  plugins: SpacePluginPinsSchema,
  declarations: SpaceDeclarationsSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  defaultRoot: Schema.optional(SpaceDeclarationRefSchema),
  off: SpaceDeclarationRefsSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  runtime: Schema.optional(SpaceRulesRuntimeSchema),
  policies: SpaceRulesPoliciesSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  retention: Schema.optional(SpaceRetentionPolicySchema),
  dictation: Schema.optional(SpaceRulesDictationSchema),
  calls: Schema.optional(SpaceRulesCallsSchema),
  folderInstructions: Schema.optional(SpaceRulesFolderInstructionsSchema),
  idleCompaction: Schema.optional(SpaceRulesIdleCompactionSchema),
  permissions: SpacePlacePermissionsSchema,
  privateNetwork: Schema.optional(SpaceRulesPrivateNetworkSchema),
})
export type SpaceRules = Schema.Schema.Type<typeof SpaceRulesSchema>

const SpaceRulesJson = Schema.toCodecJson(SpaceRulesSchema)

const RecordedSpaceRulesRuntimeSchema = Schema.Struct({
  ...SpaceRulesRuntimeSchema.fields,
  preparationRecipes: Schema.optional(ExecutionPreparationRecipesSchema),
}).pipe(
  Schema.decodeTo(SpaceRulesRuntimeSchema, {
    decode: SchemaGetter.transform((recorded) =>
      Struct.omit(recorded, ["preparationRecipes"]),
    ),
    encode: SchemaGetter.transform((runtime) => runtime),
  }),
)

const RecordedSpaceRulesJson = Schema.toCodecJson(
  SpaceRulesSchema.mapFields(
    Struct.assign({
      declarations: RecordedSpaceDeclarationsSchema.pipe(
        Schema.withDecodingDefault(Effect.succeed([])),
      ),
      runtime: Schema.optional(RecordedSpaceRulesRuntimeSchema),
      managerComputers: Schema.optional(Schema.Unknown),
    }),
  ).pipe(
    Schema.decodeTo(Schema.toType(SpaceRulesSchema), {
      decode: SchemaGetter.transform((recorded) =>
        Struct.omit(recorded, ["managerComputers"]),
      ),
      encode: SchemaGetter.transform((rules) => rules),
    }),
  ),
)

export const decodeSpaceRulesValue = Schema.decodeUnknownEffect(
  RecordedSpaceRulesJson,
  { onExcessProperty: "preserve" },
)
export const decodeSpaceRulesOption = Schema.decodeUnknownOption(
  RecordedSpaceRulesJson,
  { onExcessProperty: "preserve" },
)
export const decodeSpaceRules = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.flatMap(decodeSpaceRulesValue),
  )
export const encodeSpaceRules = Schema.encodeSync(SpaceRulesJson, {
  onExcessProperty: "preserve",
})

export function spaceRulesText(rules: SpaceRules) {
  return `${JSON.stringify(
    JSON.parse(
      canonicalJson(
        Schema.decodeUnknownSync(GatewayRecordSchema)(
          encodeSpaceRules(Struct.omit(rules, ["$schema"])),
        ),
      ),
    ),
    null,
    2,
  )}\n`
}

export function spaceRulesJsonSchema() {
  const document = Schema.toJsonSchemaDocument(SpaceRulesSchema)
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Outer Space rules",
    description:
      "The rules of one Outer Space, kept at .outer/space.json in the Space's folder. The Space's instructions are .outer/instructions.md beside it.",
    ...document.schema,
    ...(Object.keys(document.definitions).length === 0
      ? {}
      : { $defs: document.definitions }),
  }
}

export type SpaceLaw = {
  readonly inboundDelegation: SpaceInboundDelegation
  readonly membershipRequired: boolean
  readonly visibilityCeiling: Schema.Schema.Type<
    typeof EvidenceVisibilitySchema
  >
}

export const SpaceLawRecordSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  inboundDelegation: SpaceInboundDelegationSchema,
  membershipRequired: Schema.Boolean,
  visibilityCeiling: EvidenceVisibilitySchema,
})
export type SpaceLawRecord = Schema.Schema.Type<typeof SpaceLawRecordSchema>

export function spaceLawOf(rules: Pick<SpaceRules, "law">): SpaceLaw {
  return {
    inboundDelegation: rules.law?.inboundDelegation ?? "auto_accept",
    membershipRequired: rules.law?.membershipRequired ?? true,
    visibilityCeiling: rules.law?.visibilityCeiling ?? "space",
  }
}

export function spaceLawLayeredOver(
  space: SpaceLawRules | undefined,
  beneath: SpaceLawRules | undefined,
): SpaceLawRules | undefined {
  return space === undefined || beneath === undefined
    ? (space ?? beneath)
    : { ...beneath, ...space }
}

export function spaceRulesLayeredOver(
  space: SpaceRules,
  beneath: SpaceRules,
): SpaceRules {
  const law = spaceLawLayeredOver(space.law, beneath.law)
  return {
    ...space,
    ...(law === undefined ? {} : { law }),
    places: space.places ?? beneath.places,
    runtime: space.runtime ?? beneath.runtime,
    retention: space.retention ?? beneath.retention,
    calls: space.calls ?? beneath.calls,
    folderInstructions: space.folderInstructions ?? beneath.folderInstructions,
    idleCompaction: space.idleCompaction ?? beneath.idleCompaction,
    settings: { ...beneath.settings, ...space.settings },
    policies: { ...beneath.policies, ...space.policies },
  }
}

const SpaceRulesRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

type SpaceRulesRuntimeManifest = {
  version: 1
  slug: string
  id: string
  name: string
  displayName: string
  description: string | null
  spaceAvatar?: string | null
  spaceColor?: string | null
  retention: SpaceRetentionPolicy
  plugins?: unknown
  settings?: unknown
  intents?: unknown
  policies: object
  runtime?: unknown
  mcpServers?: unknown
}

export function spaceRulesRuntimeManifest(input: {
  readonly slug: string
  readonly id: string
  readonly rules: SpaceRules
}) {
  const document = Schema.decodeUnknownSync(SpaceRulesRecordSchema)(
    encodeSpaceRules(input.rules),
  )
  const rules = input.rules
  const manifest: SpaceRulesRuntimeManifest = {
    version: 1,
    slug: input.slug,
    id: input.id,
    name: rules.name,
    displayName: rules.name,
    description: rules.description ?? null,
    retention: rules.retention ?? DEFAULT_SPACE_RETENTION_POLICY,
    policies: {
      ...Schema.decodeUnknownSync(SpaceRulesRecordSchema)(
        document.policies ?? {},
      ),
      defaultEvidencePolicy:
        rules.policies.defaultEvidencePolicy ?? DEFAULT_SPACE_EVIDENCE_POLICY,
    },
  }
  if (rules.avatar !== undefined) manifest.spaceAvatar = rules.avatar
  if (rules.color !== undefined) manifest.spaceColor = rules.color
  if (rules.plugins.length > 0) manifest.plugins = document.plugins
  if (Object.keys(rules.settings).length > 0)
    manifest.settings = document.settings
  if (rules.intents.length > 0) manifest.intents = document.intents
  if (rules.runtime !== undefined) manifest.runtime = document.runtime
  if (rules.mcpServers.length > 0) manifest.mcpServers = document.mcpServers
  return manifest
}
