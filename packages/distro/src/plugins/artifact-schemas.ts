import { PREWARM_PLUGIN_ID } from "@outer/gate/contracts/space-declaration"
import { PluginSetupStepSchema } from "@outer/gate/contracts/user-plugins"
import { PluginRequirementsSchema } from "@outer/gate/contracts/plugin-dependencies"
import {
  PluginAccountsDeclarationSchema,
  PluginRemoteMcpServerSchema,
} from "@outer/gate/contracts/account-settings"
import { PluginHostDeclarationsSchema } from "@outer/gate/contracts/plugin-host-declarations"
import { SidecarNativeHelperSchema } from "@outer/authoring/sidecar-payload"
import { RuntimePackRequirementProjectionSchema } from "@outer/gate/contracts/runtime-packs"
import { PreparedPresentationContributionSetSchema } from "@outer/authoring/presentation-contribution"
import {
  PluginActivationEventSchema,
  PluginArtifactRelativePathSchema,
  PluginPermissionSchema,
  PluginProviderContributionSchema,
  PluginRuntimeProtocolMetadataSchema,
  PreparedSkillEntrySchema,
} from "@outer/gate/contracts"
import { PluginVmSetupManifestSchema } from "@outer/gate/contracts/vm-setup"
import { PluginComputerSetupSchema } from "@outer/gate/contracts/computer-setup"
import { PluginPrivateNetworkSchema } from "@outer/gate/contracts/private-network"
import { PluginNetworkOptionSchema } from "@outer/gate/contracts/network-option"
import {
  SpaceDocumentsContributionSchema,
  SpaceViewContributionSchema,
} from "@outer/gate/contracts/space-rules"
import { RequestReviewerSchema } from "@outer/gate/contracts/task-external"
import { ToolCallHookPhaseSchema } from "@outer/gate/contracts/tool-call-hooks"
import {
  PlaceScopedPromptContributionSchema,
  PromptContributionSchema,
} from "@outer/gate/contracts/worker-instruction"
import {
  HostPlacesDeclarationSchema,
  PlaceDriverDeclarationSchema,
  vmSetupManifestArtifactIssue,
} from "@outer/services/place"
import { AuthorityDeclarationSchema } from "@outer/services/protocol"
import { ProtocolRegistrationDescriptorSchema } from "@outer/services/protocols"
import {
  RuntimePackProvisionSchema,
  RuntimePackRequirementSchema,
} from "@outer/services/runtime-executable"
import { PreparedTriggerSurfaceContributionSchema } from "@outer/services/trigger"
import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

function bundlePayloadRetiredFieldError(
  value: unknown,
  path: ReadonlyArray<string> = [],
): string | undefined {
  if (!Schema.is(UnknownRecordSchema)(value)) {
    return undefined
  }
  for (const [key, entry] of Object.entries(value)) {
    if (
      /^(?:agentId|agentSessionId|runId|sessionId|subagentId|subagentRunId|laneRoot|laneRootId|laneAuthority|laneArtifactRoot)$/i.test(
        key,
      )
    ) {
      return `bundle_payload.retired_field:${[...path, key].join(".")}`
    }
    if (
      typeof entry === "string" &&
      /^(?:agent|agent_session|session|run|subagent|lane_root|lane_authority|space_lane)$/i.test(
        entry,
      )
    ) {
      return `bundle_payload.retired_value:${[...path, key].join(".")}`
    }
    const nestedError = bundlePayloadRetiredFieldError(entry, [...path, key])
    if (nestedError) return nestedError
  }
  return undefined
}

const PluginAuxiliaryInstallableSchema = Schema.Struct({
  id: NonEmptyStringSchema,
  kind: NonEmptyStringSchema,
  path: Schema.optional(PluginArtifactRelativePathSchema),
  entrypoint: Schema.optional(PluginArtifactRelativePathSchema),
  assets: Schema.optional(
    Schema.Record(Schema.String, PluginArtifactRelativePathSchema),
  ),
  permissions: Schema.optional(Schema.Array(PluginPermissionSchema)),
})

const PluginRuntimePackPackageVersionLockSchema = Schema.Struct({
  packId: NonEmptyStringSchema,
  packageName: NonEmptyStringSchema,
  resolvedVersion: NonEmptyStringSchema,
})

const SidecarTextSchema = Schema.Trim.check(Schema.isMinLength(1))

const PluginSidecarInstallCommandSchema = Schema.Struct({
  command: Schema.optional(Schema.Never),
  runtimePack: RuntimePackRequirementProjectionSchema,
  args: Schema.optional(Schema.Array(Schema.String)),
  timeoutMs: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(30 * 60_000),
    ),
  ),
})

const PluginSidecarManifestSchema = Schema.Struct({
  id: SidecarTextSchema.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
  kind: SidecarTextSchema,
  displayName: Schema.optional(SidecarTextSchema),
  ref: SidecarTextSchema,
  nativeHelper: Schema.optional(SidecarNativeHelperSchema),
  expectedHash: Schema.optional(SidecarTextSchema),
  autoInstall: Schema.optional(Schema.Boolean),
  launchAfterInstall: Schema.optional(Schema.Boolean),
  check: Schema.optional(PluginSidecarInstallCommandSchema),
  install: Schema.optional(PluginSidecarInstallCommandSchema),
})

export const PluginArtifactManifestSchema = Schema.Struct({
  ...PluginRequirementsSchema.fields,
  ...PluginHostDeclarationsSchema.fields,
  schemaVersion: Schema.Literal(4),
  id: NonEmptyStringSchema,
  displayName: NonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  version: NonEmptyStringSchema,
  engine: Schema.Struct({
    outer: NonEmptyStringSchema,
  }),
  protocol: PluginRuntimeProtocolMetadataSchema,
  entrypoint: PluginArtifactRelativePathSchema,
  permissions: Schema.Array(PluginPermissionSchema),
  image: Schema.optional(Schema.String),
  assets: Schema.optional(
    Schema.Record(Schema.String, PluginArtifactRelativePathSchema),
  ),
  auxiliaryInstallables: Schema.optional(
    Schema.Array(PluginAuxiliaryInstallableSchema),
  ),
  runtimePacks: Schema.optional(Schema.Array(RuntimePackRequirementSchema)),
  runtimePackProvisions: Schema.optional(
    Schema.Array(RuntimePackProvisionSchema),
  ),
  runtimePackPackageVersionLocks: Schema.optional(
    Schema.Array(PluginRuntimePackPackageVersionLockSchema),
  ),
  vmSetup: Schema.optional(PluginVmSetupManifestSchema),
  computerSetup: Schema.optional(PluginComputerSetupSchema),
  privateNetwork: Schema.optional(PluginPrivateNetworkSchema),
  networkOption: Schema.optional(PluginNetworkOptionSchema),
  sidecars: Schema.optional(Schema.Array(PluginSidecarManifestSchema)),
}).check(
  Schema.makeFilter((manifest) =>
    manifest.id === PREWARM_PLUGIN_ID
      ? `${PREWARM_PLUGIN_ID} is the name of Outer's own Folder prewarm Tasks, so no plugin may take it.`
      : undefined,
  ),
  Schema.makeFilter((manifest) =>
    manifest.requiresPlugins?.includes(manifest.id)
      ? "A plugin cannot require itself."
      : undefined,
  ),
  Schema.makeFilter((manifest) =>
    manifest.runtimePackProvisions?.some(
      (provision) => provision.provider.providerId !== manifest.id,
    )
      ? "Runtime-pack provisions must belong to the exact plugin artifact provider."
      : undefined,
  ),
  Schema.makeFilter((manifest) =>
    vmSetupManifestArtifactIssue({
      vmSetup: manifest.vmSetup,
      provisions: manifest.runtimePackProvisions ?? [],
    }),
  ),
)

const BundleProviderCodePayloadSchema = Schema.Struct({
  kind: Schema.Literal("provider_code"),
  id: NonEmptyStringSchema,
  artifact: PluginArtifactManifestSchema,
  contributionsPath: Schema.optional(PluginArtifactRelativePathSchema),
  integrityPath: Schema.optional(PluginArtifactRelativePathSchema),
  metadata: Schema.optional(UnknownRecordSchema),
})

const BundleDeclarativeContentPayloadKindSchema = Schema.Literals([
  "skill",
  "callable",
  "space_place",
  "evidence_schema",
  "template",
])

const BundleDeclarativeContentObjectRefSchema = Schema.Struct({
  contentAddress: NonEmptyStringSchema,
  mediaType: Schema.optional(NonEmptyStringSchema),
  path: Schema.optional(PluginArtifactRelativePathSchema),
  bytes: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  metadata: Schema.optional(UnknownRecordSchema),
})

const BundleDeclarativeContentPayloadSchema = Schema.Struct({
  kind: Schema.Literal("declarative_content"),
  contentKind: BundleDeclarativeContentPayloadKindSchema,
  id: NonEmptyStringSchema,
  displayName: Schema.optional(NonEmptyStringSchema),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  objects: Schema.Array(BundleDeclarativeContentObjectRefSchema).check(
    Schema.isMinLength(1),
  ),
  preparedSkill: Schema.optional(PreparedSkillEntrySchema),
  protocolRegistration: Schema.optional(ProtocolRegistrationDescriptorSchema),
  authority: Schema.optional(Schema.Array(AuthorityDeclarationSchema)),
  entrypoint: Schema.optional(Schema.Never),
  permissions: Schema.optional(Schema.Never),
  artifact: Schema.optional(Schema.Never),
  metadata: Schema.optional(UnknownRecordSchema),
}).check(
  Schema.makeFilter((payload) => {
    const retiredFieldError = bundlePayloadRetiredFieldError(payload.metadata)
    if (retiredFieldError) return retiredFieldError
    if (payload.contentKind === "skill" && !payload.preparedSkill) {
      return "bundle_payload.prepared_skill_missing"
    }
    if (payload.preparedSkill && payload.contentKind !== "skill") {
      return "bundle_payload.prepared_skill_content_kind_invalid"
    }
    if (payload.contentKind === "template" || payload.contentKind === "skill")
      return undefined
    if (!payload.protocolRegistration) {
      return `bundle_payload.protocol_registration_missing:${payload.contentKind}`
    }
    const hasMatchingRegistration =
      payload.protocolRegistration.declarations.some(
        (declaration) => declaration.kind === payload.contentKind,
      )
    return hasMatchingRegistration
      ? undefined
      : `bundle_payload.protocol_registration_missing:${payload.contentKind}`
  }),
)

const BundlePayloadSchema = Schema.Union([
  BundleProviderCodePayloadSchema,
  BundleDeclarativeContentPayloadSchema,
])

export const BundleManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: NonEmptyStringSchema,
  displayName: NonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  version: NonEmptyStringSchema,
  engine: Schema.Struct({
    outer: NonEmptyStringSchema,
  }),
  payloads: Schema.Array(BundlePayloadSchema).check(Schema.isMinLength(1)),
  image: Schema.optional(Schema.String),
  assets: Schema.optional(
    Schema.Record(Schema.String, PluginArtifactRelativePathSchema),
  ),
  metadata: Schema.optional(UnknownRecordSchema),
})

const PluginContributionRecordSchema = UnknownRecordSchema

export const PluginSetupContributionSchema = Schema.Struct({
  label: NonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  spaceFields: Schema.optional(Schema.Array(NonEmptyStringSchema)),
  spaceAvatar: Schema.optional(Schema.Boolean),
  auto: Schema.optional(Schema.Boolean),
  account: Schema.optional(NonEmptyStringSchema),
  steps: Schema.optional(Schema.Array(PluginSetupStepSchema)),
})

const PluginContributesSchema = Schema.Struct({
  promptSections: Schema.optional(Schema.Boolean),
  staticPromptSections: Schema.optional(Schema.Array(PromptContributionSchema)),
  placePromptSections: Schema.optional(
    Schema.Array(PlaceScopedPromptContributionSchema),
  ),
  spaceDeclarations: Schema.optional(Schema.Boolean),
  requestReviewers: Schema.optional(Schema.Array(RequestReviewerSchema)),
  toolCallHooks: Schema.optional(Schema.Array(ToolCallHookPhaseSchema)),
  settings: Schema.optional(Schema.NullOr(PluginContributionRecordSchema)),
  providers: Schema.optional(Schema.Array(PluginProviderContributionSchema)),
  triggerSurface: Schema.optional(PreparedTriggerSurfaceContributionSchema),
  infrastructureHostProviders: Schema.optional(
    Schema.Array(PluginContributionRecordSchema),
  ),
  placeDrivers: Schema.optional(Schema.Array(PlaceDriverDeclarationSchema)),
  hostPlaces: Schema.optional(HostPlacesDeclarationSchema),
  scriptedModelAdapters: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: NonEmptyStringSchema,
        module: NonEmptyStringSchema,
        exportName: NonEmptyStringSchema,
      }),
    ),
  ),
  skills: Schema.optional(Schema.Array(PreparedSkillEntrySchema)),
  presentations: Schema.optional(PreparedPresentationContributionSetSchema),
  spaceDocuments: Schema.optional(SpaceDocumentsContributionSchema),
  spaceView: Schema.optional(SpaceViewContributionSchema),
  remoteMcpServers: Schema.optional(Schema.Array(PluginRemoteMcpServerSchema)),
  accounts: Schema.optional(PluginAccountsDeclarationSchema),
  setup: Schema.optional(PluginSetupContributionSchema),
}).check(
  Schema.makeFilter((value) => {
    const retainedInlineSkills = (value.providers ?? []).some((provider) => {
      const capabilities = Array.isArray(provider.capabilities)
        ? provider.capabilities
        : []
      return capabilities.some((capability) => {
        if (!Schema.is(UnknownRecordSchema)(capability)) {
          return false
        }
        if (capability.type !== "metadata") return false
        const metadata = capability.metadata
        return (
          Schema.is(UnknownRecordSchema)(metadata) &&
          Array.isArray(metadata.skills)
        )
      })
    })
    if (retainedInlineSkills) {
      return "Prepared plugin contributions cannot retain inline metadata.skills; use contributes.skills."
    }
    return undefined
  }),
)

export const PluginContributionsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(4),
  pluginId: NonEmptyStringSchema,
  activationEvents: Schema.Array(PluginActivationEventSchema),
  contributes: PluginContributesSchema,
})

const Sha256HexSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
export const MAXIMUM_PLUGIN_INTEGRITY_BYTES = 256 * 1024 * 1024

export const PluginIntegritySchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  algorithm: Schema.Literal("sha256"),
  artifactFingerprint: Sha256HexSchema,
  files: Schema.Record(
    PluginArtifactRelativePathSchema,
    Schema.Struct({
      sha256: Sha256HexSchema,
      bytes: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(MAXIMUM_PLUGIN_INTEGRITY_BYTES),
      ),
    }),
  ),
  totalBytes: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAXIMUM_PLUGIN_INTEGRITY_BYTES),
  ),
  manifestHash: Sha256HexSchema,
  contributionsHash: Sha256HexSchema,
  triggerSurface: Schema.optional(PreparedTriggerSurfaceContributionSchema),
  signature: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  publisher: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  build: Schema.optional(UnknownRecordSchema),
})

export type PluginArtifactManifest = Schema.Schema.Type<
  typeof PluginArtifactManifestSchema
>
export type BundleManifest = Schema.Schema.Type<typeof BundleManifestSchema>
export type PluginContributions = Schema.Schema.Type<
  typeof PluginContributionsSchema
>
export type PluginIntegrity = Schema.Schema.Type<typeof PluginIntegritySchema>

export type PluginArtifact = {
  readonly rootPath: string
  readonly manifest: PluginArtifactManifest
  readonly contributions: PluginContributions
  readonly integrity: PluginIntegrity
  readonly raw: {
    readonly manifest: string
    readonly contributions: string
    readonly integrity: string
  }
}
