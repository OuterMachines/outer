import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"

export const VM_SETUP_LOG_MAX_BYTES = 65_536
export const VM_SETUP_SPACE_SCRIPT_MAX_BYTES = 32_768
export const VM_SCREEN_ACCENT_VARIABLE = "OUTER_SCREEN_ACCENT"
export const VM_SCREEN_AVATAR_VARIABLE = "OUTER_SCREEN_AVATAR"
export const VM_SCREEN_PERSON_VARIABLE = "OUTER_SCREEN_PERSON"
export const VM_SCREEN_TIME_ZONE_VARIABLE = "OUTER_SCREEN_TIME_ZONE"

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength

export const vmSetupScriptIssue = (script: string, formBytes?: number) =>
  script.includes("\u0000")
    ? "VM setup scripts cannot contain NUL characters."
    : formBytes !== undefined && utf8Bytes(script) > formBytes
      ? `This form takes VM setup scripts up to ${formBytes} bytes.`
      : undefined

export const VmSetupSectionIdSchema = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u),
)

export const VmSetupPhaseSchema = Schema.Literals(["setup", "boot"])
export type VmSetupPhase = Schema.Schema.Type<typeof VmSetupPhaseSchema>

export const VmSetupSectionSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("plugin"),
    pluginId: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("space") }),
])
export type VmSetupSectionSource = Schema.Schema.Type<
  typeof VmSetupSectionSourceSchema
>

export const VmSetupSectionRefSchema = Schema.Struct({
  phase: VmSetupPhaseSchema,
  source: VmSetupSectionSourceSchema,
  sectionId: VmSetupSectionIdSchema,
  digest: GatewayContentAddressSchema,
})
export type VmSetupSectionRef = Schema.Schema.Type<
  typeof VmSetupSectionRefSchema
>

export const SpaceVmSetupScriptSchema = Schema.String.check(
  Schema.makeFilter((script) => vmSetupScriptIssue(script)),
)

export const SpaceVmSetupPluginSectionSchema = Schema.Struct({
  phase: VmSetupPhaseSchema,
  pluginId: GatewayNonEmptyStringSchema,
  pluginName: GatewayNonEmptyStringSchema,
  sectionId: VmSetupSectionIdSchema,
  runsIn: Schema.optional(Schema.Literal("own-vms")),
  script: Schema.String,
})
export type SpaceVmSetupPluginSection = Schema.Schema.Type<
  typeof SpaceVmSetupPluginSectionSchema
>

export const VmSetupStateSchema = Schema.Literals([
  "none",
  "building",
  "ready",
  "failed",
  "expired",
])
export type VmSetupState = Schema.Schema.Type<typeof VmSetupStateSchema>

export const VmSetupFailedSectionSchema = Schema.Struct({
  ...VmSetupSectionRefSchema.fields,
  exitCode: Schema.NullOr(Schema.Int),
  timedOut: Schema.Boolean,
})
export type VmSetupFailedSection = Schema.Schema.Type<
  typeof VmSetupFailedSectionSchema
>

export const VmSetupEgressReceiptSummarySchema = Schema.Struct({
  method: Schema.NullOr(Schema.String),
  host: Schema.NullOr(Schema.String),
  outcome: GatewayNonEmptyStringSchema,
  httpStatus: Schema.NullOr(Schema.Int),
})

export const VmSetupStatusSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  placeId: Schema.NullOr(GatewayNonEmptyStringSchema),
  state: VmSetupStateSchema,
  builtAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  assembledDigest: Schema.NullOr(GatewayContentAddressSchema),
  bootDigest: Schema.NullOr(GatewayContentAddressSchema),
  sections: Schema.Array(VmSetupSectionRefSchema),
  failedSection: Schema.NullOr(VmSetupFailedSectionSchema),
  log: Schema.String.check(
    Schema.makeFilter((log) =>
      utf8Bytes(log) <= VM_SETUP_LOG_MAX_BYTES
        ? undefined
        : `VM setup logs are limited to ${VM_SETUP_LOG_MAX_BYTES} bytes.`,
    ),
  ),
  logTruncated: Schema.Boolean,
  egressReceipts: Schema.Array(VmSetupEgressReceiptSummarySchema).check(
    Schema.isMaxLength(64),
  ),
  updatedAt: Schema.NullOr(Schema.String),
  unreadable: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Why this setup cannot be read right now, such as the computer that runs the VM being out of reach. The other fields then say nothing about it.",
  }),
})
export type VmSetupStatus = Schema.Schema.Type<typeof VmSetupStatusSchema>

export const SpaceVmPlaceSetupSchema = Schema.Struct({
  state: VmSetupStateSchema,
  rebuild: Schema.Boolean,
}).annotate({
  description:
    "This Space's VM setup for a place that needs one: its state, and rebuild, whether an earlier build of it was ready before. Until the state is ready the place takes none of this Space's Tasks, which run on the next attached place.",
})
export type SpaceVmPlaceSetup = Schema.Schema.Type<
  typeof SpaceVmPlaceSetupSchema
>

export const VmSetupFailedSchema = Schema.Struct({
  code: Schema.Literal("vm_setup_failed"),
  spaceId: GatewayNonEmptyStringSchema,
  section: VmSetupFailedSectionSchema,
})
export type VmSetupFailed = Schema.Schema.Type<typeof VmSetupFailedSchema>

export const VmBootFailedSchema = Schema.Struct({
  code: Schema.Literal("vm_boot_failed"),
  spaceId: GatewayNonEmptyStringSchema,
  section: VmSetupFailedSectionSchema,
})
export type VmBootFailed = Schema.Schema.Type<typeof VmBootFailedSchema>

export const vmSetupSectionLabel = (section: {
  readonly source: VmSetupSectionSource
  readonly sectionId: string
}) =>
  section.source.kind === "space"
    ? `space/${section.sectionId}`
    : `${section.source.pluginId}/${section.sectionId}`

export const VmSetupArtifactReferenceSchema = Schema.Struct({
  packId: Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u),
  ),
  entrypoint: Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
  ),
})
export type VmSetupArtifactReference = Schema.Schema.Type<
  typeof VmSetupArtifactReferenceSchema
>

export const vmSetupArtifactVariablePrefix = (packId: string) =>
  `OUTER_ARTIFACT_${packId.toUpperCase().replaceAll(/[^A-Z0-9]/gu, "_")}`

export const VmSetupToolPathSchema = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((value) =>
    /^\/[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/u.test(value) &&
    !value.split("/").some((part) => part === "." || part === "..")
      ? undefined
      : "VM setup tool paths must be canonical absolute paths.",
  ),
)

export const VmSetupToolSchema = Schema.Struct({
  name: Schema.String.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
  ),
  path: VmSetupToolPathSchema,
})
export type VmSetupTool = Schema.Schema.Type<typeof VmSetupToolSchema>

const PluginSectionScriptSchema = Schema.String.check(
  Schema.makeFilter((script) =>
    script.trim() === ""
      ? "VM setup sections need a script."
      : vmSetupScriptIssue(script),
  ),
)

export const VmSetupSectionPlatformSchema = Schema.Literals([
  "linux",
  "darwin",
]).annotate({
  description:
    "The guest platform a plugin VM setup section is for, Linux when it is left out. Plugin VM setup runs only in Linux guests, so a macOS section installs nothing: it names the tools the macOS image already holds, which its template build checks.",
})
export type VmSetupSectionPlatform = Schema.Schema.Type<
  typeof VmSetupSectionPlatformSchema
>

export const vmSetupSectionPlatform = (section: {
  readonly platform?: VmSetupSectionPlatform | undefined
}): VmSetupSectionPlatform => section.platform ?? "linux"

export const VmSetupSectionRunsInSchema = Schema.Literals([
  "space-vms",
  "own-vms",
]).annotate({
  description:
    "Which of a Space's VMs a plugin VM setup section runs in, every VM of the Space when it is left out. With own-vms it runs only in the VMs of places its own plugin offers, such as a check that the plugin's VM image holds the tools it names; its tools still count for every VM of the Space on its platform.",
})
export type VmSetupSectionRunsIn = Schema.Schema.Type<
  typeof VmSetupSectionRunsInSchema
>

export const vmSetupSectionRunsIn = (section: {
  readonly runsIn?: VmSetupSectionRunsIn | undefined
}): VmSetupSectionRunsIn => section.runsIn ?? "space-vms"

export const PluginVmSetupSectionSchema = Schema.Struct({
  sectionId: VmSetupSectionIdSchema,
  platform: Schema.optional(VmSetupSectionPlatformSchema),
  runsIn: Schema.optional(VmSetupSectionRunsInSchema),
  script: PluginSectionScriptSchema,
  artifacts: Schema.optional(
    Schema.Array(VmSetupArtifactReferenceSchema).check(
      Schema.makeFilter((artifacts) =>
        new Set(artifacts.map((artifact) => artifact.packId)).size ===
        artifacts.length
          ? undefined
          : "A VM setup section lists each runtime pack at most once.",
      ),
      Schema.makeFilter((artifacts) =>
        new Set(
          artifacts.map((artifact) =>
            vmSetupArtifactVariablePrefix(artifact.packId),
          ),
        ).size === artifacts.length
          ? undefined
          : "A VM setup section cannot list runtime packs whose environment variable names collide.",
      ),
    ),
  ),
  tools: Schema.optional(
    Schema.Array(VmSetupToolSchema).check(
      Schema.makeFilter((tools) =>
        new Set(tools.map((tool) => tool.name)).size === tools.length
          ? undefined
          : "A VM setup section declares each tool once.",
      ),
    ),
  ),
}).check(
  Schema.makeFilter((section) =>
    vmSetupSectionPlatform(section) === "linux" ||
    (section.artifacts?.length ?? 0) === 0
      ? undefined
      : "Only a Linux VM setup section installs runtime packs, since plugin VM setup runs only in Linux guests.",
  ),
)
export type PluginVmSetupSection = Schema.Schema.Type<
  typeof PluginVmSetupSectionSchema
>

const VM_BOOT_SECTION_IDEMPOTENCE_RULE =
  "A VM boot section runs as root on every launch, behind that launch's Task egress: when the VM cold-boots from the setup snapshot or a fork of it, and when a Task wakes from a suspended checkpoint. It must be idempotent: it may find the daemons it starts already running with an earlier launch's settings, and must restart or reconfigure them so they use the current launch's egress credential."

export const PluginVmBootSectionSchema = Schema.Struct({
  sectionId: VmSetupSectionIdSchema,
  script: PluginSectionScriptSchema,
  tools: Schema.optionalKey(
    Schema.Never.annotate({
      message:
        "A VM boot section cannot declare tools: declare them on the setup section that installs them.",
    }),
  ),
}).annotate({ description: VM_BOOT_SECTION_IDEMPOTENCE_RULE })
export type PluginVmBootSection = Schema.Schema.Type<
  typeof PluginVmBootSectionSchema
>

const uniqueSectionIds = (
  sections: ReadonlyArray<{ readonly sectionId: string }>,
) =>
  new Set(sections.map((section) => section.sectionId)).size === sections.length
    ? undefined
    : "VM setup section ids are unique within a plugin."

export const PluginVmSetupManifestSchema = Schema.Struct({
  sections: Schema.optional(
    Schema.Array(PluginVmSetupSectionSchema).check(
      Schema.makeFilter(uniqueSectionIds),
    ),
  ),
  bootSections: Schema.optional(
    Schema.Array(PluginVmBootSectionSchema).check(
      Schema.makeFilter(uniqueSectionIds),
    ),
  ),
})
export type PluginVmSetupManifest = Schema.Schema.Type<
  typeof PluginVmSetupManifestSchema
>

export const VM_SETUP_HARNESS_ROOT = "/opt/outer/harness"
export const VM_GUEST_RUNTIME_ROOT = "/var/lib/visor/agent-fence.json.runtime"
export const VM_GUEST_ATTACHED_ROOT = "/usr/lib/visor/agent-disk"
export const VM_MACOS_GUEST_ATTACHED_ROOT = "/usr/local/lib/outer/attached"
export const PLACE_RUNTIME_ENVIRONMENT = "OUTER_PLACE_RUNTIME"
export const VM_SETUP_HARNESS_INSTALLS_PATH =
  "/var/lib/outer/vm-setup/harness-installs.json"
export const VM_SETUP_HARNESS_INSTALLS_MAX_BYTES = 65_536
export const VM_SETUP_HARNESS_RECORD_MARKER = "::outer-vm-setup-harness::"
export const VM_SETUP_HARNESS_INSTALLS_SCHEMA_VERSION =
  "outer.vm-setup-harness-installs.v1"

const HARNESS_PATH_SEGMENT = /^[A-Za-z0-9_+-][A-Za-z0-9._+-]*$/u
const HARNESS_NAME_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

export const vmSetupHarnessPathIssue = (input: {
  readonly path: string
  readonly version: string
  readonly root?: string
}) => {
  const root = input.root ?? VM_SETUP_HARNESS_ROOT
  const prefix = `${root}/`
  if (!input.path.startsWith(prefix) || input.path.length > 512)
    return `Installed harnesses live under ${root}.`
  const [name, version, ...rest] = input.path.slice(prefix.length).split("/")
  if (
    name === undefined ||
    !HARNESS_NAME_SEGMENT.test(name) ||
    version !== input.version ||
    rest.length === 0 ||
    rest.some(
      (part) =>
        !HARNESS_PATH_SEGMENT.test(part) || part === "." || part === "..",
    )
  )
    return `Installed harness paths are ${root}/<name>/<version>/<file>.`
  return undefined
}

const harnessInstallFields = {
  pluginId: GatewayNonEmptyStringSchema,
  sectionId: VmSetupSectionIdSchema,
  packId: VmSetupArtifactReferenceSchema.fields.packId,
  entrypoint: VmSetupArtifactReferenceSchema.fields.entrypoint,
  version: Schema.String.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
  ),
  digest: GatewayContentAddressSchema,
  path: Schema.String,
}

export const makeVmSetupHarnessInstallSchema = (root: string) =>
  Schema.Struct(harnessInstallFields).check(
    Schema.makeFilter((install) =>
      vmSetupHarnessPathIssue({
        path: install.path,
        version: install.version,
        root,
      }),
    ),
  )

export const VmSetupHarnessInstallSchema = makeVmSetupHarnessInstallSchema(
  VM_SETUP_HARNESS_ROOT,
)
export type VmSetupHarnessInstall = Schema.Schema.Type<
  typeof VmSetupHarnessInstallSchema
>

const uniqueHarnessInstalls = (
  installs: ReadonlyArray<{
    readonly packId: string
    readonly entrypoint: string
  }>,
) =>
  new Set(installs.map((install) => `${install.packId}\0${install.entrypoint}`))
    .size === installs.length
    ? undefined
    : "VM setup records each installed harness entrypoint once."

export const makeVmSetupHarnessInstallListSchema = (root: string) =>
  Schema.Array(makeVmSetupHarnessInstallSchema(root)).check(
    Schema.isMaxLength(64),
    Schema.makeFilter(uniqueHarnessInstalls),
  )

export const VmSetupHarnessInstallListSchema =
  makeVmSetupHarnessInstallListSchema(VM_SETUP_HARNESS_ROOT)

export const makeVmSetupHarnessInstallsDocumentSchema = (root: string) =>
  Schema.Struct({
    schemaVersion: Schema.Literal(VM_SETUP_HARNESS_INSTALLS_SCHEMA_VERSION),
    planDigest: GatewayContentAddressSchema,
    installs: makeVmSetupHarnessInstallListSchema(root),
  })

export const VmSetupHarnessInstallsDocumentSchema =
  makeVmSetupHarnessInstallsDocumentSchema(VM_SETUP_HARNESS_ROOT)
export type VmSetupHarnessInstallsDocument = Schema.Schema.Type<
  typeof VmSetupHarnessInstallsDocumentSchema
>
