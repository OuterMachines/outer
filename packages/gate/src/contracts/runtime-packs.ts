import { PlaceRequirementsSchema } from "@outer/gate/contracts/place-requirements"
import { RuntimePackSupplyTargetSchema } from "@outer/gate/contracts/runtime-pack-supply-target"
import { VmSetupToolPathSchema } from "@outer/gate/contracts/vm-setup"
export {
  RUNTIME_PACK_GUEST_VM_SETUP_DELIVERY,
  RuntimePackPlaceGuestSupplyTargetSchema,
  RuntimePackGuestDeliverySchema,
  RuntimePackGuestTargetSchema,
  RuntimePackSupplyTargetSchema,
  type RuntimePackPlaceGuestSupplyTarget,
  type RuntimePackGuestDelivery,
  type RuntimePackGuestTarget,
  type RuntimePackSupplyTarget,
} from "@outer/gate/contracts/runtime-pack-supply-target"
import { RuntimePackChildEnvironmentDeclarationSchema } from "@outer/process-environment/runtime-pack-child"
import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"

export const RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION =
  "runtime-pack-requirement-plan.v1" as const

export const RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION =
  "outer.runtime-pack-product-status.v2" as const
export const RUNTIME_PACK_GRANT_SCHEMA_VERSION =
  "outer.runtime-pack-grant.v1" as const
export const RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION =
  "outer.runtime-pack-invocation-binding.v1" as const

const RuntimePackIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
)
const RuntimePackEntrypointSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/),
)
function runtimePackRangeBound(value: string) {
  return value.split(".").map(Number)
}
const RuntimePackVersionRangeSchema = Schema.String.check(
  Schema.isPattern(
    /^(?:\^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|>=(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?: <(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))?)$/,
  ),
  Schema.makeFilter((value) => {
    const bounds = /^>=(\S+) <(\S+)$/u.exec(value)
    if (!bounds) return undefined
    const floor = runtimePackRangeBound(bounds[1]!)
    const ceiling = runtimePackRangeBound(bounds[2]!)
    const comparison =
      ceiling[0]! - floor[0]! ||
      ceiling[1]! - floor[1]! ||
      ceiling[2]! - floor[2]!
    return comparison > 0
      ? undefined
      : "Runtime-pack version range ceilings must be above their floors."
  }),
)
const RuntimePackVersionSchema = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
)
const RuntimePackContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const RuntimePackStableIdentitySchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:[._:-][a-z0-9]+)*$/u),
)
const RuntimePackPositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const RuntimePackNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const RuntimePackIsoDateTimeSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u),
)
const RuntimePacksBindingIdSchema = GatewayNonEmptyStringSchema
const RuntimePacksPluginIdSchema = GatewayNonEmptyStringSchema

export const RuntimePackCapabilityRefSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("product"),
    bindingId: RuntimePacksBindingIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin"),
    pluginId: RuntimePacksPluginIdSchema,
  }),
])
export type RuntimePackCapabilityRef = Schema.Schema.Type<
  typeof RuntimePackCapabilityRefSchema
>

export const RuntimePackRequirementProjectionSchema = Schema.Struct({
  usage: Schema.optional(Schema.Literal("attempt-api-client")),
  packId: RuntimePackIdSchema,
  versionRange: RuntimePackVersionRangeSchema,
  entrypoint: RuntimePackEntrypointSchema,
})

export const RuntimePackRequirementPlanSchema = Schema.Struct({
  placeRequirements: Schema.optional(PlaceRequirementsSchema),
  schemaVersion: Schema.Literal(RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION),
  planFingerprint: RuntimePackContentAddressSchema,
  sourceFingerprint: RuntimePackContentAddressSchema,
  requirements: Schema.Array(
    Schema.Struct({
      ...RuntimePackRequirementProjectionSchema.fields,
      environment: Schema.optional(
        RuntimePackChildEnvironmentDeclarationSchema,
      ),
    }),
  ).check(
    Schema.isMaxLength(256),
    Schema.makeFilter((requirements) =>
      requirements.every(
        (requirement, index) =>
          index === 0 ||
          `${requirements[index - 1]!.packId}\0${requirements[index - 1]!.entrypoint}\0${requirements[index - 1]!.versionRange}` <
            `${requirement.packId}\0${requirement.entrypoint}\0${requirement.versionRange}`,
      )
        ? undefined
        : "Runtime-pack requirements must be ordered and unique.",
    ),
  ),
})
export type RuntimePackRequirementPlan = Schema.Schema.Type<
  typeof RuntimePackRequirementPlanSchema
>

export const RuntimePackCapabilityStateSchema = Schema.Literals([
  "available",
  "acquisition_required",
  "acquiring",
  "manual_install_required",
  "offline",
  "unavailable",
  "corrupt",
  "incompatible",
  "unwitnessable",
  "revoked",
])
export type RuntimePackCapabilityState = Schema.Schema.Type<
  typeof RuntimePackCapabilityStateSchema
>

export const RuntimePackCapabilityErrorStateSchema = Schema.Literals([
  "acquisition_required",
  "manual_install_required",
  "offline",
  "unavailable",
  "corrupt",
  "incompatible",
  "unwitnessable",
  "revoked",
])

export const RuntimePackCapabilityDiagnosticSchema = Schema.Struct({
  code: RuntimePackCapabilityErrorStateSchema,
  message: GatewayNonEmptyStringSchema,
  retryable: Schema.Boolean,
})

export const RuntimePackSanitizedRemediationSchema = Schema.Struct({
  responsibleParty: Schema.Literals([
    "user",
    "administrator",
    "fleet-operator",
  ]),
  summary: GatewayNonEmptyStringSchema,
  instructions: GatewayNonEmptyStringSchema,
  documentationUrl: Schema.optional(GatewayNonEmptyStringSchema),
})

export const RuntimePackResolvedMemberProjectionSchema = Schema.Struct({
  packId: RuntimePackIdSchema,
  version: RuntimePackVersionSchema,
  mode: Schema.Literals(["managed", "ambient"]),
  provisionFingerprint: RuntimePackContentAddressSchema,
  witnessFingerprint: RuntimePackContentAddressSchema,
  dependencyPackIds: Schema.Array(RuntimePackIdSchema).check(
    Schema.isMaxLength(64),
  ),
})

export const RuntimePackTargetProjectionSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
})
export type RuntimePackTargetProjection = Schema.Schema.Type<
  typeof RuntimePackTargetProjectionSchema
>

export const RuntimePackAcquisitionPhaseSchema = Schema.Literals([
  "resolving",
  "downloading",
  "verifying",
  "extracting",
  "publishing",
  "failed",
])
export type RuntimePackAcquisitionPhase = Schema.Schema.Type<
  typeof RuntimePackAcquisitionPhaseSchema
>

export const RuntimePackAcquisitionProgressSchema = Schema.Struct({
  target: RuntimePackTargetProjectionSchema,
  phase: RuntimePackAcquisitionPhaseSchema,
  resolvedVersion: Schema.NullOr(RuntimePackVersionSchema),
  receivedBytes: RuntimePackNonNegativeIntegerSchema,
  expectedBytes: Schema.NullOr(RuntimePackNonNegativeIntegerSchema),
  startedAt: RuntimePackIsoDateTimeSchema,
  updatedAt: RuntimePackIsoDateTimeSchema,
  interruption: Schema.optional(
    Schema.Struct({
      failures: RuntimePackNonNegativeIntegerSchema,
      since: RuntimePackIsoDateTimeSchema,
      retryAt: RuntimePackIsoDateTimeSchema,
      detail: Schema.String.check(Schema.isMaxLength(4_096)),
    }).annotate({
      description:
        "Present while the download is cut off and waits to try again from where it stopped: how many tries in a row failed, when bytes last arrived, when it tries next, and the last failure as the source reported it.",
    }),
  ),
}).check(
  Schema.makeFilter((progress) =>
    (progress.expectedBytes !== null &&
      progress.receivedBytes > progress.expectedBytes) ||
    progress.updatedAt < progress.startedAt
      ? "Runtime-pack acquisition progress must stay within its expected bytes and time order."
      : undefined,
  ),
)
export type RuntimePackAcquisitionProgress = Schema.Schema.Type<
  typeof RuntimePackAcquisitionProgressSchema
>

export const RuntimePackSupplySelectionTriggerSchema = Schema.Literals([
  "user-selection",
  "update-check",
])
export type RuntimePackSupplySelectionTrigger = Schema.Schema.Type<
  typeof RuntimePackSupplySelectionTriggerSchema
>

export const RuntimePackSupplySelectionReasonSchema = Schema.Literals([
  "user-action",
  "plugin-enabled",
  "plugin-active",
])
export type RuntimePackSupplySelectionReason = Schema.Schema.Type<
  typeof RuntimePackSupplySelectionReasonSchema
>

export const RuntimePackSupplySelectionOutcomeSchema = Schema.Struct({
  state: Schema.Literals(["activated", "retained", "failed"]),
  trigger: RuntimePackSupplySelectionTriggerSchema,
  resolvedVersion: Schema.NullOr(RuntimePackVersionSchema),
  failure: Schema.NullOr(
    Schema.Struct({
      code: GatewayNonEmptyStringSchema,
      message: GatewayNonEmptyStringSchema,
    }),
  ),
  completedAt: RuntimePackIsoDateTimeSchema,
})
export type RuntimePackSupplySelectionOutcome = Schema.Schema.Type<
  typeof RuntimePackSupplySelectionOutcomeSchema
>

export const RuntimePackSupplySelectionProjectionSchema = Schema.Struct({
  target: RuntimePackTargetProjectionSchema,
  reason: RuntimePackSupplySelectionReasonSchema,
  selectedAt: RuntimePackIsoDateTimeSchema,
  lastOutcome: Schema.NullOr(RuntimePackSupplySelectionOutcomeSchema),
})
export type RuntimePackSupplySelectionProjection = Schema.Schema.Type<
  typeof RuntimePackSupplySelectionProjectionSchema
>

export const RuntimePackProductStatusSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION),
  capability: RuntimePackCapabilityRefSchema,
  capabilityLabel: GatewayNonEmptyStringSchema,
  requirement: RuntimePackRequirementProjectionSchema,
  selectedComputerId: RuntimePackStableIdentitySchema,
  compositionFingerprint: RuntimePackContentAddressSchema,
  policyId: RuntimePackStableIdentitySchema,
  policyRevision: RuntimePackPositiveIntegerSchema,
  convergenceRevision: RuntimePackPositiveIntegerSchema,
  state: RuntimePackCapabilityStateSchema,
  resolutionSetFingerprint: Schema.NullOr(RuntimePackContentAddressSchema),
  resolution: Schema.NullOr(RuntimePackResolvedMemberProjectionSchema),
  remediation: Schema.NullOr(RuntimePackSanitizedRemediationSchema),
  diagnostic: Schema.NullOr(RuntimePackCapabilityDiagnosticSchema),
  actions: Schema.Array(Schema.Literals(["reconcile", "repair"])).check(
    Schema.isMaxLength(2),
  ),
  acquisition: Schema.NullOr(RuntimePackAcquisitionProgressSchema),
  resolvedVersion: Schema.optional(RuntimePackVersionSchema),
  selection: Schema.optional(RuntimePackSupplySelectionProjectionSchema),
})
export type RuntimePackProductStatus = Schema.Schema.Type<
  typeof RuntimePackProductStatusSchema
>

export const RuntimePackProductStatusListSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION),
  statuses: Schema.Array(RuntimePackProductStatusSchema),
})
export type RuntimePackProductStatusList = Schema.Schema.Type<
  typeof RuntimePackProductStatusListSchema
>

export const RuntimePackOpaqueReferenceSchema = Schema.String.check(
  Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
)

export const RuntimePackCredentialBindingReferenceSchema = Schema.String.check(
  Schema.isPattern(/^rpc_[A-Za-z0-9_-]{24,160}$/u),
)

export const RuntimePackCredentialBindingRefSchema = Schema.Struct({
  reference: RuntimePackCredentialBindingReferenceSchema,
  versionFingerprint: RuntimePackContentAddressSchema,
})
export type RuntimePackCredentialBindingRef = Schema.Schema.Type<
  typeof RuntimePackCredentialBindingRefSchema
>

export const RuntimePackCredentialBindingRefListSchema = Schema.Array(
  RuntimePackCredentialBindingRefSchema,
).check(
  Schema.isMaxLength(16),
  Schema.makeFilter((bindings) =>
    new Set(bindings.map((binding) => binding.reference)).size ===
    bindings.length
      ? undefined
      : "Runtime-pack credential binding references must be unique.",
  ),
)

export const RuntimePackChildEnvironmentDeclarationEntrySchema = Schema.Struct({
  packId: RuntimePackIdSchema,
  entrypoint: RuntimePackEntrypointSchema,
  environment: RuntimePackChildEnvironmentDeclarationSchema,
})
export type RuntimePackChildEnvironmentDeclarationEntry = Schema.Schema.Type<
  typeof RuntimePackChildEnvironmentDeclarationEntrySchema
>

export const RuntimePackChildEnvironmentDeclarationListSchema = Schema.Array(
  RuntimePackChildEnvironmentDeclarationEntrySchema,
).check(
  Schema.isMaxLength(256),
  Schema.makeFilter((entries) =>
    new Set(entries.map((entry) => `${entry.packId}\0${entry.entrypoint}`))
      .size === entries.length
      ? undefined
      : "Runtime-pack child environment declarations must name each entrypoint once.",
  ),
)

export const RuntimePackActionInputSchema = Schema.Struct({
  capability: RuntimePackCapabilityRefSchema,
  packId: RuntimePackIdSchema,
  entrypoint: RuntimePackEntrypointSchema,
  action: Schema.Literals(["reconcile", "repair", "acquire", "release"]),
})
export type RuntimePackActionInput = Schema.Schema.Type<
  typeof RuntimePackActionInputSchema
>

const RuntimePackGuestInstallSlotFields = {
  grantRef: RuntimePackOpaqueReferenceSchema,
  packId: RuntimePackIdSchema,
  entrypoint: RuntimePackEntrypointSchema,
}

const RuntimePackGuestInstallSectionFields = {
  ...RuntimePackGuestInstallSlotFields,
  pluginId: GatewayNonEmptyStringSchema,
  sectionId: Schema.String.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u),
  ),
}

export const RUNTIME_PACK_GUEST_COPY_ROOT = "/opt/outer/guest-packs"
export const RUNTIME_PACK_GUEST_COPY_RECORD_ROOT = "/var/lib/outer/guest-packs"
export const RUNTIME_PACK_GUEST_COPY_RECORD_SCHEMA_VERSION =
  "outer.runtime-pack-guest-copy.v1"
export const RUNTIME_PACK_GUEST_COPY_SCHEMA_VERSION =
  "outer.runtime-pack-guest-copy-identity.v1"

const GUEST_COPY_PATH_SEGMENT = /^[A-Za-z0-9_+-][A-Za-z0-9._+-]*$/u

export const runtimePackGuestCopyRelativePathIssue = (path: string) =>
  path.length > 0 &&
  path.length <= 512 &&
  path
    .split("/")
    .every(
      (part) =>
        GUEST_COPY_PATH_SEGMENT.test(part) && part !== "." && part !== "..",
    )
    ? undefined
    : "A copied runtime-pack file is a relative path of plain name segments."

export type RuntimePackGuestCopyRoots = {
  readonly copies: string
  readonly records: string
}

export const RUNTIME_PACK_GUEST_COPY_ROOTS: RuntimePackGuestCopyRoots = {
  copies: RUNTIME_PACK_GUEST_COPY_ROOT,
  records: RUNTIME_PACK_GUEST_COPY_RECORD_ROOT,
}

export const runtimePackGuestCopyDirectory = (
  copyDigest: string,
  copies: string = RUNTIME_PACK_GUEST_COPY_ROOT,
) => `${copies}/${copyDigest.slice("sha256:".length)}`

export const runtimePackGuestCopyRecordPath = (
  copyDigest: string,
  records: string = RUNTIME_PACK_GUEST_COPY_RECORD_ROOT,
) => `${records}/${copyDigest.slice("sha256:".length)}.json`

export const runtimePackGuestCopyPathIssue = (input: {
  readonly path: string
  readonly copyDigest: string
}) => {
  const folder = `/${input.copyDigest.slice("sha256:".length)}/`
  const at = input.path.indexOf(folder)
  return at > 0 &&
    runtimePackGuestCopyRelativePathIssue(
      input.path.slice(at + folder.length),
    ) === undefined
    ? undefined
    : `A copied runtime pack lives in a folder named ${folder} inside its place's copy folder.`
}

const RuntimePackGuestCopyEntrypointSchema = Schema.Struct({
  entrypoint: RuntimePackEntrypointSchema,
  path: VmSetupToolPathSchema,
  digest: RuntimePackContentAddressSchema,
})

export const RuntimePackGuestCopyRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_GUEST_COPY_RECORD_SCHEMA_VERSION),
  packId: RuntimePackIdSchema,
  version: RuntimePackVersionSchema,
  copyDigest: RuntimePackContentAddressSchema,
  entrypoints: Schema.Array(RuntimePackGuestCopyEntrypointSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
  ),
}).check(
  Schema.makeFilter((record) =>
    record.entrypoints.every(
      (entry) =>
        runtimePackGuestCopyPathIssue({
          path: entry.path,
          copyDigest: record.copyDigest,
        }) === undefined,
    ) &&
    new Set(record.entrypoints.map((entry) => entry.entrypoint)).size ===
      record.entrypoints.length
      ? undefined
      : "A guest copy record names each entrypoint once, inside its copy.",
  ),
)
export type RuntimePackGuestCopyRecord = Schema.Schema.Type<
  typeof RuntimePackGuestCopyRecordSchema
>

export const RuntimePackGuestInstallSlotSchema = Schema.Union([
  Schema.Struct({
    ...RuntimePackGuestInstallSectionFields,
    source: Schema.Literal("vm_setup"),
  }),
  Schema.Struct({
    ...RuntimePackGuestInstallSectionFields,
    source: Schema.Literal("vm_setup_tool"),
    path: VmSetupToolPathSchema,
  }),
  Schema.Struct({
    ...RuntimePackGuestInstallSlotFields,
    source: Schema.Literal("host_copy"),
    pluginId: GatewayNonEmptyStringSchema,
    version: RuntimePackVersionSchema,
    copyDigest: RuntimePackContentAddressSchema,
    path: VmSetupToolPathSchema,
    digest: RuntimePackContentAddressSchema,
  }).check(
    Schema.makeFilter((slot) =>
      runtimePackGuestCopyPathIssue({
        path: slot.path,
        copyDigest: slot.copyDigest,
      }),
    ),
  ),
])

export const RuntimePackAttemptBindingSchema = Schema.Struct({
  processorSessionId: Schema.optional(RuntimePackStableIdentitySchema),
  requirementPlan: Schema.optional(RuntimePackRequirementPlanSchema),
  supplyTarget: Schema.optional(RuntimePackSupplyTargetSchema),
  schemaVersion: Schema.Literal(RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION),
  selectedComputerId: RuntimePackStableIdentitySchema,
  resolutionSetFingerprint: RuntimePackContentAddressSchema,
  grantRecipeFingerprint: RuntimePackContentAddressSchema,
  opaqueExecutionGrantIds: Schema.Array(RuntimePackOpaqueReferenceSchema).check(
    Schema.isMaxLength(256),
    Schema.makeFilter((values) =>
      new Set(values).size === values.length
        ? undefined
        : "Runtime-pack Invocation grant references must be unique.",
    ),
  ),
  guestInstalls: Schema.optional(
    Schema.Array(RuntimePackGuestInstallSlotSchema).check(
      Schema.isMaxLength(256),
      Schema.makeFilter((values) =>
        new Set(values.map((value) => value.grantRef)).size === values.length &&
        new Set(values.map((value) => `${value.packId}\0${value.entrypoint}`))
          .size === values.length
          ? undefined
          : "Runtime-pack guest installs must name each grant and entrypoint once.",
      ),
    ),
  ),
}).check(
  Schema.makeFilter((binding) => {
    const supply = binding.supplyTarget
    if (
      (supply?.kind === "place_guest") !==
      (binding.guestInstalls !== undefined)
    )
      return "Environment-guest runtime packs are VM setup installs, copies of the host's own packs, or tools a VM setup section declares, exactly when the supply target is the place guest."
    if (
      supply?.kind === "place_guest" &&
      (binding.guestInstalls ?? []).some(
        (slot) =>
          slot.source !== "vm_setup_tool" &&
          (slot.source === "host_copy") !==
            (supply.guestTarget.platform === "darwin"),
      )
    )
      return "A macOS guest gets copies of the host's own packs, and a Linux guest gets what its VM setup installed."
    return (binding.guestInstalls ?? []).every((slot) =>
      binding.opaqueExecutionGrantIds.includes(slot.grantRef),
    )
      ? undefined
      : "Runtime-pack guest installs must bind issued Invocation grants."
  }),
)
export type RuntimePackAttemptBinding = Schema.Schema.Type<
  typeof RuntimePackAttemptBindingSchema
>

export const RuntimePackAttemptGrantSupplySchema = Schema.Struct({
  mode: Schema.Literals(["managed", "ambient"]),
  target: RuntimePackTargetProjectionSchema,
})
export type RuntimePackAttemptGrantSupply = Schema.Schema.Type<
  typeof RuntimePackAttemptGrantSupplySchema
>

export const RuntimePackAttemptGrantProjectionSchema = Schema.Struct({
  packId: RuntimePackIdSchema,
  version: RuntimePackVersionSchema,
  contentAddress: RuntimePackContentAddressSchema,
  entrypoint: RuntimePackEntrypointSchema,
  grantRef: RuntimePackOpaqueReferenceSchema,
  resolutionSetFingerprint: RuntimePackContentAddressSchema,
  supply: Schema.optional(RuntimePackAttemptGrantSupplySchema),
})
export type RuntimePackAttemptGrantProjection = Schema.Schema.Type<
  typeof RuntimePackAttemptGrantProjectionSchema
>

export const RuntimePackAttemptGrantProjectionListSchema = Schema.Array(
  RuntimePackAttemptGrantProjectionSchema,
).check(
  Schema.isMaxLength(256),
  Schema.makeFilter((values) =>
    new Set(values.map((value) => value.grantRef)).size === values.length
      ? undefined
      : "Runtime-pack Invocation grant projection references must be unique.",
  ),
)

export const RuntimePackGrantOwnerSchema = Schema.Struct({
  operationKind: Schema.Literals([
    "attempt",
    "folder",
    "plugin-cell",
    "processor-session",
    "host",
  ]),
  operationId: RuntimePackStableIdentitySchema,
  spaceId: RuntimePackStableIdentitySchema,
  taskId: Schema.optional(RuntimePackStableIdentitySchema),
  attemptId: Schema.optional(RuntimePackStableIdentitySchema),
  folderOperationId: Schema.optional(RuntimePackStableIdentitySchema),
}).check(
  Schema.makeFilter((owner) => {
    if (
      owner.operationKind === "processor-session" &&
      (!owner.taskId || owner.attemptId !== undefined)
    )
      return "A resident Processor process requires its conversation Task and no Attempt owner."
    if (
      owner.operationKind === "attempt" &&
      (!owner.taskId || !owner.attemptId || !owner.attemptId)
    ) {
      return "Attempt-owned runtime-pack authority requires exact Task, Invocation, and Attempt identities."
    }
    if (
      owner.operationKind === "folder" &&
      (!owner.taskId || !owner.folderOperationId)
    ) {
      return "Resource-owned runtime-pack authority requires exact Task and folder-operation identities."
    }
    return undefined
  }),
)
export type RuntimePackGrantOwner = Schema.Schema.Type<
  typeof RuntimePackGrantOwnerSchema
>

export const RuntimePackGrantSchema = Schema.Struct({
  supplyTarget: Schema.optional(RuntimePackSupplyTargetSchema),
  schemaVersion: Schema.Literal(RUNTIME_PACK_GRANT_SCHEMA_VERSION),
  grantRef: RuntimePackOpaqueReferenceSchema,
  leaseRef: RuntimePackOpaqueReferenceSchema,
  selectedComputerId: RuntimePackStableIdentitySchema,
  owner: RuntimePackGrantOwnerSchema,
  resolutionSetFingerprint: RuntimePackContentAddressSchema,
  packId: RuntimePackIdSchema,
  provisionFingerprint: RuntimePackContentAddressSchema,
  entrypoint: RuntimePackEntrypointSchema,
  policyRevision: RuntimePackPositiveIntegerSchema,
  convergenceRevision: RuntimePackPositiveIntegerSchema,
  issuedAt: RuntimePackIsoDateTimeSchema,
  expiresAt: RuntimePackIsoDateTimeSchema,
})
export type RuntimePackGrant = Schema.Schema.Type<typeof RuntimePackGrantSchema>

export const decodeRuntimePackGrant = Schema.decodeUnknownEffect(
  RuntimePackGrantSchema,
  { onExcessProperty: "error" },
)
