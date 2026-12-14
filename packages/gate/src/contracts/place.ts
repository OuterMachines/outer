import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  CommandSandboxSchema,
  PlaceWebAccessSchema,
  SpacePermissionChoiceSchema,
} from "@outer/gate/contracts/space-place-permission"
import { Schema, SchemaGetter, Struct } from "effect"

export const TASK_PLACE_SCHEMA_VERSION = "task-place.v1" as const

export const UNPLACED_PLACE_ID = "unplaced"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const Sha256 = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

export const WorkspaceIsolationOwnerSchema = Schema.Literals([
  "folder_owned",
  "place_owned",
])
export type WorkspaceIsolationOwner = Schema.Schema.Type<
  typeof WorkspaceIsolationOwnerSchema
>

export const TaskPlaceStateSchema = Schema.Literals([
  "allocating",
  "ready",
  "active",
  "recovery_pending",
  "releasing",
  "released",
])
export type TaskPlaceState = Schema.Schema.Type<typeof TaskPlaceStateSchema>

export const TaskPlaceBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_PLACE_SCHEMA_VERSION),
  placeId: NonEmptyString,
  taskId: NonEmptyString,
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  fence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  workspaceIsolationOwner: WorkspaceIsolationOwnerSchema,
  providerId: NonEmptyString,
  profileId: NonEmptyString,
  bindingFingerprint: Sha256,
})
export type TaskPlaceBinding = Schema.Schema.Type<typeof TaskPlaceBindingSchema>

export const decodeTaskPlaceBinding = Schema.decodeUnknownSync(
  TaskPlaceBindingSchema,
  { onExcessProperty: "error" },
)

export const PlaceIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
)
export type PlaceId = Schema.Schema.Type<typeof PlaceIdSchema>

export const PlaceInstanceScopeSchema = Schema.Literals(["space", "task"])
export type PlaceInstanceScope = Schema.Schema.Type<
  typeof PlaceInstanceScopeSchema
>

export const PlaceFeatureSchema = Schema.Literals([
  "binaries",
  "commands",
  "harness",
  "program",
  "screen",
  "task_folders",
  "tools",
])
export type PlaceFeature = Schema.Schema.Type<typeof PlaceFeatureSchema>

export const PlaceTargetSchema = Schema.Literals([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64-glibc",
  "linux-x64-glibc",
  "linux-arm64-musl",
  "linux-x64-musl",
]).annotate({
  identifier: "PlaceTarget",
  description:
    "The platform a place's exec server runs on: its operating system, processor and, on Linux, its C library. A plugin piece that names no entry for a target is not offered there.",
})
export type PlaceTarget = Schema.Schema.Type<typeof PlaceTargetSchema>

export const EXEC_SERVER_TARGETS: ReadonlyArray<PlaceTarget> =
  PlaceTargetSchema.literals

export const PlaceHostedToolsSchema = Schema.Struct({
  name: NonEmptyString.annotate({
    description:
      'What the places tool calls these tools, such as "Claude Code\'s file and shell tools".',
  }),
  tools: Schema.Array(NonEmptyString).check(Schema.isMinLength(1)).annotate({
    description:
      "The harness's own tools that need a counterpart in a place, by the names its native tool list uses.",
  }),
  targets: Schema.Array(PlaceTargetSchema).annotate({
    description:
      "The systems the counterpart has builds for: its runtime pack's targets, or Outer's exec server's when the tools run through it.",
  }),
  needs: Schema.Array(PlaceFeatureSchema).annotate({
    description:
      "What the tools need from a place; a place that cannot do one of them does not host them.",
  }),
  runtimePack: Schema.optional(NonEmptyString).annotate({
    description:
      "The runtime pack the counterpart starts from in a place, such as Claude Code's tool server; a place where it could not be made ready does not host the tools until something changes.",
  }),
}).annotate({
  identifier: "PlaceHostedTools",
  description:
    "A harness's own file and shell tools, declared like a plugin's tool server: a place hosts them when its system is among their targets and it can do all they need.",
})
export type PlaceHostedTools = Schema.Schema.Type<typeof PlaceHostedToolsSchema>

export const PlacePowerSchema = Schema.Literals(["suspend", "stop", "none"])
export type PlacePower = Schema.Schema.Type<typeof PlacePowerSchema>

export const PlaceLimitSchema = Schema.Struct({
  feature: PlaceFeatureSchema,
  sentence: NonEmptyString,
})
export type PlaceLimit = Schema.Schema.Type<typeof PlaceLimitSchema>

export const PlaceFolderModeSchema = Schema.Literals([
  "copied_in",
  "on_disk",
]).annotate({
  identifier: "PlaceFolderMode",
  description:
    "How a place reaches Folders: on_disk reads each where it already is and edits a copy made at the first edit; copied_in works only on copies inside the place.",
})
export type PlaceFolderMode = Schema.Schema.Type<typeof PlaceFolderModeSchema>

export const PlaceFolderSettingSchema = Schema.Struct({
  supports: Schema.Array(PlaceFolderModeSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      values.every((value, index) => index === 0 || values[index - 1]! < value)
        ? undefined
        : "A place names each Folder mode it supports once, sorted.",
    ),
  ),
  starting: PlaceFolderModeSchema,
})
  .check(
    Schema.makeFilter((setting) =>
      setting.supports.includes(setting.starting)
        ? undefined
        : "A place starts with a Folder mode it supports.",
    ),
  )
  .annotate({ identifier: "PlaceFolderSetting" })
export type PlaceFolderSetting = Schema.Schema.Type<
  typeof PlaceFolderSettingSchema
>

export const declarePlaceFolders = Schema.decodeUnknownSync(
  PlaceFolderSettingSchema,
)

export const PlaceFolderViewsSchema = Schema.Literals([
  "copy",
  "live",
]).annotate({
  identifier: "PlaceFolderViews",
  description:
    "What a Task reads of a Folder on disk before it edits it: live links the Folder where it is, read-only, until the Task's first edit makes its own copy; copy makes the Task's copy of each Folder it may edit when its links are set up, and shows a Folder it may only read as its recorded version, so the live folder is never shared into the place.",
})
export type PlaceFolderViews = Schema.Schema.Type<typeof PlaceFolderViewsSchema>

export function placeFolderViews(
  declaration: {
    readonly folderViews?: PlaceFolderViews
  } | null,
): PlaceFolderViews {
  return declaration?.folderViews ?? "live"
}

const folderModeWords = {
  copied_in: "copied in",
  on_disk: "on disk",
} as const satisfies Record<PlaceFolderMode, string>

export function placeFolderMode(input: {
  readonly folders: PlaceFolderSetting
  readonly chosen: PlaceFolderMode | undefined
}): PlaceFolderMode {
  return input.chosen !== undefined &&
    input.folders.supports.includes(input.chosen)
    ? input.chosen
    : input.folders.starting
}

export function placeFolderModeRefusal(input: {
  readonly placeId: string
  readonly folders: PlaceFolderSetting
  readonly mode: PlaceFolderMode
}) {
  return input.folders.supports.includes(input.mode)
    ? undefined
    : `The ${input.placeId} place reaches Folders only ${input.folders.supports.map((mode) => folderModeWords[mode]).join(" or ")}, so its Folder setting cannot be ${folderModeWords[input.mode]}.`
}

export const PlaceDeclarationSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  displayName: NonEmptyString,
  unbound: Schema.Boolean,
  power: PlacePowerSchema,
  target: PlaceTargetSchema,
  sharesInstance: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Whether a Space's Tasks share one instance of this place, as the places on this computer do. Absent or false gives every Task an instance of its own, as each VM does, which another Task joins by the VM's name.",
    }),
  ),
  standing: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "The place is one machine per Space that stays on until it is removed, which every Task of the Space works in, as the Space's macOS VM is: a single place, with no VMs to name, hold or let go of.",
    }),
  ),
  instances: Schema.optional(
    Schema.Array(PlaceInstanceScopeSchema).annotate({
      description:
        "The instances a place offered when it was recorded before the Task's creator chose the instance. Nothing reads it; it is accepted so those records still decode.",
    }),
  ),
  cannot: Schema.Array(PlaceLimitSchema).check(
    Schema.makeFilter((values) =>
      values.every(
        (value, index) =>
          index === 0 || values[index - 1]!.feature < value.feature,
      )
        ? undefined
        : "A place states each thing it cannot run once, sorted by feature.",
    ),
  ),
  folders: PlaceFolderSettingSchema,
  folderViews: Schema.optional(
    PlaceFolderViewsSchema.annotate({
      description:
        "What a Task here reads of a Folder on disk before it edits it. Absent is live.",
    }),
  ),
  warmMinutes: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How long an idle instance of this place is kept for its Task, in minutes. Absent or 0 releases it after each turn.",
    }),
  ),
  defaultPermission: Schema.optional(
    SpacePermissionChoiceSchema.annotate({
      description:
        "The permission choice a Space gets for this place when its permissions list has no entry for it. Absent asks for approval.",
    }),
  ),
  defaultWebAccess: Schema.optional(
    PlaceWebAccessSchema.annotate({
      description:
        "The web access a Space gets for this place when its permissions list sets none for it. Absent is on, with command network.",
    }),
  ),
  defaultNetwork: Schema.optional(
    Schema.Literals(["open", "locked", "direct"]).annotate({
      description:
        "The network a Space's Tasks get in this place when the Space has set none for it. Absent is open. A place whose machine has its own internet connection, which Outer cannot filter, declares direct.",
    }),
  ),
  commandSandbox: Schema.optional(
    CommandSandboxSchema.annotate({
      description:
        "How the harness sandboxes each command it runs here. Absent runs commands as they are.",
    }),
  ),
  startsDetached: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "A new Space starts without this place attached; a person attaches it to use it.",
    }),
  ),
})
export type PlaceDeclaration = Schema.Schema.Type<typeof PlaceDeclarationSchema>

export const EnvironmentDigestSchema = Sha256.annotate({
  identifier: "EnvironmentDigest",
  description:
    "One sha256 over everything that fixes what runs in a place: for a VM its template, its helper or VMM binaries, its kernel, its exec server and its setup; for this computer and its sandbox the provider's prepared plugin, its sandbox profile and the runtime it runs.",
})
export type EnvironmentDigest = Schema.Schema.Type<
  typeof EnvironmentDigestSchema
>

export const PlaceStartSchema = Schema.Struct({
  restored: Schema.Boolean,
  restoreFailure: Schema.optional(NonEmptyString),
  execServerUpgrade: Schema.optional(
    Schema.Struct({ from: Sha256, to: Sha256 }),
  ),
  execServerUpgradeFailure: Schema.optional(NonEmptyString),
}).annotate({
  identifier: "PlaceStart",
  description:
    "How a VM reached ready: restored from the memory saved for its place digest, or booted. A restore that failed names why, and the VM was then booted once instead. When the VM's exec server was not the Gateway's own build, execServerUpgrade names the build it replaced and the build it runs now; when it could not be replaced, execServerUpgradeFailure says why and the VM kept its own.",
})
export type PlaceStart = Schema.Schema.Type<typeof PlaceStartSchema>

export const TaskEnvironmentEntrySchema = Schema.Struct({
  placeId: PlaceIdSchema,
  host: Schema.optional(ComputerIdentityRefSchema),
})
export type TaskPlaceEntry = Schema.Schema.Type<
  typeof TaskEnvironmentEntrySchema
>

const RecordedInstanceSchema = Schema.optional(
  PlaceInstanceScopeSchema.annotate({
    description:
      "The instance a Task's creator chose before each place declared whether its Tasks share one. Nothing reads it; it is accepted so those records still decode.",
  }),
)

const DROPS_RETIRED_KEYS = {
  parseOptions: { onExcessProperty: "ignore" },
} as const

const FALLBACKS_DESCRIPTION =
  "The places after the first, in the order they were listed: when the ones before cannot run an Attempt, the next one takes it."

function fallbacksSchema<Entry extends Schema.Top>(entry: Entry) {
  return Schema.optional(
    Schema.Array(entry)
      .check(Schema.isMinLength(1))
      .annotate({ description: FALLBACKS_DESCRIPTION }),
  )
}

const RECORDED_FALLBACKS_KEYS = { recordedFallbacks: "then" } as const

function fallbacksUnderTheirName<
  Entry extends object,
  Recorded extends {
    readonly recordedFallbacks?: ReadonlyArray<Entry>
    readonly fallbacks?: ReadonlyArray<Entry>
  },
>({ recordedFallbacks, ...current }: Recorded) {
  return recordedFallbacks === undefined || current.fallbacks !== undefined
    ? current
    : { ...current, fallbacks: recordedFallbacks }
}

export const TaskPlaceChoiceSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  host: Schema.optional(ComputerIdentityRefSchema),
  source: Schema.Literals(["chosen", "default"]),
  fallbacks: fallbacksSchema(TaskEnvironmentEntrySchema),
}).annotate(DROPS_RETIRED_KEYS)
export type TaskPlaceChoice = Schema.Schema.Type<typeof TaskPlaceChoiceSchema>

export const RecordedTaskPlaceChoiceSchema = Schema.Struct({
  ...TaskPlaceChoiceSchema.fields,
  recordedFallbacks: fallbacksSchema(TaskEnvironmentEntrySchema),
})
  .pipe(Schema.encodeKeys(RECORDED_FALLBACKS_KEYS))
  .annotate(DROPS_RETIRED_KEYS)
  .pipe(
    Schema.decodeTo(TaskPlaceChoiceSchema, {
      decode: SchemaGetter.transform(fallbacksUnderTheirName),
      encode: SchemaGetter.transform((choice) => choice),
    }),
  )

export const TaskPlacePreferenceSchema = Schema.Struct({
  list: Schema.optional(
    Schema.Array(TaskEnvironmentEntrySchema).check(Schema.isMinLength(1)),
  ),
  with: Schema.optional(
    NonEmptyString.annotate({
      description:
        "The Task whose instance this Task runs in: beside it while it runs, or on after it.",
    }),
  ),
  readOnly: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "The Task runs with the instance's own permissions made read-only: nothing it runs writes any file but its own scratch.",
    }),
  ),
  withoutWorkspace: Schema.optional(Schema.Literal(true)),
  parentWorkspace: Schema.optional(NonEmptyString),
  pinnedAt: Schema.optional(
    NonEmptyString.annotate({
      description: "When the list was chosen for this Task.",
    }),
  ),
}).annotate(DROPS_RETIRED_KEYS)
export const TaskPlacePinSchema = Schema.Struct({
  ...TaskPlacePreferenceSchema.fields,
  vm: Schema.optional(
    NonEmptyString.check(
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
    ),
  ),
}).annotate(DROPS_RETIRED_KEYS)
export type TaskPlacePin = Schema.Schema.Type<typeof TaskPlacePinSchema>

const AttemptInputPlaceSchema = Schema.Struct({
  place: Schema.optional(RecordedTaskPlaceChoiceSchema),
})

export const decodeAttemptInputPlace = Schema.decodeUnknownOption(
  AttemptInputPlaceSchema,
)

export const TaskPlaceRequestEntrySchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: Schema.optional(NonEmptyString),
})
export type TaskPlaceRequestEntry = Schema.Schema.Type<
  typeof TaskPlaceRequestEntrySchema
>

export const TaskPlaceRequestSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: Schema.optional(NonEmptyString),
  fallbacks: fallbacksSchema(TaskPlaceRequestEntrySchema),
})
export type TaskPlaceRequest = Schema.Schema.Type<typeof TaskPlaceRequestSchema>

export const RecordedTaskPlaceRequestSchema = Schema.Struct({
  ...TaskPlaceRequestSchema.fields,
  recordedFallbacks: fallbacksSchema(TaskPlaceRequestEntrySchema),
  instance: RecordedInstanceSchema,
}).pipe(
  Schema.encodeKeys(RECORDED_FALLBACKS_KEYS),
  Schema.decodeTo(TaskPlaceRequestSchema, {
    decode: SchemaGetter.transform((recorded) =>
      fallbacksUnderTheirName(Struct.omit(recorded, ["instance"])),
    ),
    encode: SchemaGetter.transform((request) => request),
  }),
)

export function placeKey(placeId: string, computerId: string | undefined) {
  return `${placeId}@${computerId ?? ""}`
}

export const PARENT_PLACE_VM = "parent" as const

export type PlaceName = {
  readonly place: string
  readonly vm?: string | undefined
}

const PLACE_WITH_VM =
  /^([a-z0-9][a-z0-9._-]{0,127}(?:@[^:]+)?):([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/u

export function parsePlaceName(named: string): PlaceName {
  const trimmed = named.trim()
  const parts = PLACE_WITH_VM.exec(trimmed)
  const place = parts?.[1]
  const vm = parts?.[2]
  if (place === undefined || vm === undefined) return { place: trimmed }
  return {
    place,
    vm: vm.toLowerCase() === PARENT_PLACE_VM ? PARENT_PLACE_VM : vm,
  }
}

export function printPlaceName(name: PlaceName) {
  return name.vm === undefined ? name.place : `${name.place}:${name.vm}`
}

export const PlaceCheckRefusalReasonSchema = Schema.Literals([
  "no_place_attached",
  "place_not_attached",
  "place_not_allowed_by_product",
  "place_not_offered",
  "place_cannot_run",
  "nothing_can_run",
  "computer_unknown",
  "computer_ambiguous",
  "place_not_open_to_author",
  "place_not_on_collective_computer",
  "place_not_allowed_by_policy",
  "place_not_offered_yet",
  "place_not_attached_by_its_owner",
  "declared_task_not_approved",
  "isolated_place_required",
])
export type PlaceCheckRefusalReason = Schema.Schema.Type<
  typeof PlaceCheckRefusalReasonSchema
>

export const ComputerCandidateSchema = Schema.Struct({
  computerId: NonEmptyString,
  name: NonEmptyString,
})
export type ComputerCandidate = Schema.Schema.Type<
  typeof ComputerCandidateSchema
>

export const PlaceCheckRefusalSchema = Schema.Struct({
  reason: PlaceCheckRefusalReasonSchema,
  placeId: Schema.NullOr(PlaceIdSchema),
  message: NonEmptyString,
  candidates: Schema.optional(Schema.Array(ComputerCandidateSchema)),
})
export type PlaceCheckRefusal = Schema.Schema.Type<
  typeof PlaceCheckRefusalSchema
>
