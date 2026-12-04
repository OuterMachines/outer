import { RuntimePackSupplyTargetSchema } from "@outer/gate/contracts/runtime-pack-supply-target"
import {
  PlaceIdSchema,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  ContextIdentityOwnerPrincipalRefSchema,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import { Schema } from "effect"

export const EXECUTION_HOST_CONTRACT_SCHEMA_VERSION =
  "execution-host-contract.v2" as const
export const EXECUTION_WORKSPACE_LEASE_SCHEMA_VERSION =
  "execution-workspace-lease.v1" as const
export const PHYSICAL_EXECUTION_RECEIPT_SCHEMA_VERSION =
  "physical-execution-receipt.v2" as const
const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const Sha256ContentAddress = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const AbsoluteLogicalPath = Schema.String.check(
  Schema.isPattern(/^\/(?:[^/\0]+(?:\/[^/\0]+)*)?$/u),
)
const IsoTimestamp = NonEmptyString.check(
  Schema.makeFilter((value) => {
    const milliseconds = Date.parse(value)
    return Number.isNaN(milliseconds) ||
      new Date(milliseconds).toISOString() !== value
      ? "Expected a canonical UTC ISO timestamp."
      : undefined
  }),
)

export const ExecutionHostProviderIdSchema = NonEmptyString
export const ExecutionHostProfileIdSchema = NonEmptyString
export const ExecutionCellIdSchema = NonEmptyString
export const ExecutionLaunchIdSchema = NonEmptyString
export const ExecutionSpaceIdSchema = NonEmptyString
export const ExecutionWorkspaceLeaseIdSchema = NonEmptyString
export const ExecutionWorkspaceFolderRefSchema = NonEmptyString
export const PhysicalExecutionReceiptIdSchema = NonEmptyString
export const ExecutionMachineIdSchema = NonEmptyString
export const ExecutionEnvironmentProjectionIdSchema = NonEmptyString
export const ExecutionCredentialGrantIdSchema = NonEmptyString
export const ExecutionEgressPolicyRefSchema = NonEmptyString
export const ExecutionHostAuthorityGrantIdSchema = NonEmptyString
function orderedUnique(values: ReadonlyArray<string>) {
  return values.every(
    (value, index) => index === 0 || values[index - 1]! < value,
  )
}

export const ExecutionConfinementClassSchema = Schema.Literals([
  "unconfined",
  "kernel_confined",
  "container_confined",
  "vm_confined",
])
export type ExecutionConfinementClass = Schema.Schema.Type<
  typeof ExecutionConfinementClassSchema
>

export const EXECUTION_CONFINEMENT_CLASS_ORDER = {
  unconfined: 0,
  kernel_confined: 1,
  container_confined: 2,
  vm_confined: 3,
} as const satisfies Readonly<Record<ExecutionConfinementClass, number>>

export function executionConfinementClassSatisfies(input: {
  readonly actual: ExecutionConfinementClass
  readonly minimum: ExecutionConfinementClass
}) {
  return (
    EXECUTION_CONFINEMENT_CLASS_ORDER[input.actual] >=
    EXECUTION_CONFINEMENT_CLASS_ORDER[input.minimum]
  )
}

export const ExecutionEvidenceCustodySchema = Schema.Literals([
  "validator_constructed",
])
export type ExecutionEvidenceCustody = Schema.Schema.Type<
  typeof ExecutionEvidenceCustodySchema
>

export const ExecutionEnvironmentProjectionClassSchema = Schema.Literals([
  "kernel_service",
  "managed_app",
  "mcp",
  "sidecar",
  "supervisor",
  "confinement_provider_host",
  "isolated_cell",
  "ambient_login_shell_bootstrap",
])
export type ExecutionEnvironmentProjectionClass = Schema.Schema.Type<
  typeof ExecutionEnvironmentProjectionClassSchema
>

export const ExecutionEnforcementMechanismSchema = Schema.Literals([
  "darwin_seatbelt",
  "linux_namespace",
  "virtual_machine",
  "none",
])
export type ExecutionEnforcementMechanism = Schema.Schema.Type<
  typeof ExecutionEnforcementMechanismSchema
>

export const ExecutionBrokerSupportSchema = Schema.Struct({
  credential: Schema.Literals(["none", "host_substitution", "host_operation"]),
  egress: Schema.Literals(["none", "cooperative", "enforced"]),
  hostControl: Schema.Literals(["none", "declarative"]),
})
export type ExecutionBrokerSupport = Schema.Schema.Type<
  typeof ExecutionBrokerSupportSchema
>

export const ExecutionRecoverySupportSchema = Schema.Literals([
  "none",
  "cleanup_only",
])
export type ExecutionRecoverySupport = Schema.Schema.Type<
  typeof ExecutionRecoverySupportSchema
>

export const ExecutionValidatorRequirementSchema = Schema.Struct({
  kind: Schema.Literals(["kernel_local", "computer_attestation"]),
  independentFromProvider: Schema.Literal(true),
})
export type ExecutionValidatorRequirement = Schema.Schema.Type<
  typeof ExecutionValidatorRequirementSchema
>

export const PlaceProvenanceSchema = Schema.Struct({
  projectionId: ExecutionEnvironmentProjectionIdSchema,
  projectionClass: ExecutionEnvironmentProjectionClassSchema,
  projectionDigest: Sha256ContentAddress,
  sourceTags: Schema.Array(NonEmptyString).check(
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Place source tags must be ordered and unique.",
    ),
  ),
})
export type PlaceProvenance = Schema.Schema.Type<typeof PlaceProvenanceSchema>

export const ExecutionEgressFactSchema = Schema.Literals([
  "ambient_direct",
  "brokered_cooperative",
  "brokered_enforced",
  "denied",
  "unobserved",
])
export type ExecutionEgressFact = Schema.Schema.Type<
  typeof ExecutionEgressFactSchema
>

export const ExecutionNetworkPostureSchema = Schema.Literals([
  "open",
  "locked",
  "direct",
])
export type ExecutionNetworkPosture = Schema.Schema.Type<
  typeof ExecutionNetworkPostureSchema
>

export const ExecutionNetworkFactSchema = Schema.Struct({
  posture: ExecutionNetworkPostureSchema,
  egress: ExecutionEgressFactSchema,
})
export type ExecutionNetworkFact = Schema.Schema.Type<
  typeof ExecutionNetworkFactSchema
>

export const EXECUTION_DIRECT_NETWORK_DEVICE = "network:direct"
export const EXECUTION_EXEC_EGRESS_DEVICE = "network:exec-egress"

export const ExecutionCredentialCustodyFactSchema = Schema.Struct({
  holder: Schema.Literals(["own_logins", "outer_custody"]),
  rawMaterialDelivered: Schema.Literal(false),
  method: Schema.Literals([
    "host_substitution",
    "host_operation",
    "not_required",
  ]),
  grantIds: Schema.Array(ExecutionCredentialGrantIdSchema),
})
export type ExecutionCredentialCustodyFact = Schema.Schema.Type<
  typeof ExecutionCredentialCustodyFactSchema
>

export const ExecutionDirectNetworkFactSchema = Schema.Literals([
  "possible",
  "denied_enforced",
  "unobserved",
])
export type ExecutionDirectNetworkFact = Schema.Schema.Type<
  typeof ExecutionDirectNetworkFactSchema
>

export const ExecutionBrokerEnforcementFactSchema = Schema.Literals([
  "not_available",
  "cooperative",
  "enforced",
  "unobserved",
])
export type ExecutionBrokerEnforcementFact = Schema.Schema.Type<
  typeof ExecutionBrokerEnforcementFactSchema
>

export const ExecutionValidatorEvidenceSchema = Schema.Struct({
  challengeFingerprint: Sha256ContentAddress,
  evidenceFingerprint: Sha256ContentAddress,
  validatorFingerprint: Sha256ContentAddress,
  result: Schema.Literal("verified"),
})
export type ExecutionValidatorEvidence = Schema.Schema.Type<
  typeof ExecutionValidatorEvidenceSchema
>

export const ExecutionRecoveryObservationSchema = Schema.Struct({
  recovery: Schema.Literals(["not_required", "recovered", "unobserved"]),
  cleanup: Schema.Literals([
    "complete",
    "pending",
    "not_applicable",
    "unobserved",
  ]),
})
export type ExecutionRecoveryObservation = Schema.Schema.Type<
  typeof ExecutionRecoveryObservationSchema
>

export const ExecutionLaunchIdentitySchema = Schema.Struct({
  identityClass: Schema.Literals(["task", "system_control_plane"]),
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
})
export type ExecutionLaunchIdentity = Schema.Schema.Type<
  typeof ExecutionLaunchIdentitySchema
>

export const ExecutionAuthorityGrantRefSchema = Schema.Struct({
  grantId: NonEmptyString,
  kind: Schema.Literals([
    "credential",
    "egress",
    "host_control",
    "git_fetch",
    "git_receive",
  ]),
  grantFingerprint: Sha256ContentAddress,
})
export type ExecutionAuthorityGrantRef = Schema.Schema.Type<
  typeof ExecutionAuthorityGrantRefSchema
>

export const PlaceRunSchema = Schema.Struct({
  placeId: Schema.NullOr(PlaceIdSchema),
  isolation: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("own"),
      person: ContextIdentityOwnerPrincipalRefSchema,
    }),
    Schema.Struct({ kind: Schema.Literal("isolated") }),
  ]),
})
export type PlaceRun = Schema.Schema.Type<typeof PlaceRunSchema>

export const ExecutionWorkspaceKindSchema = Schema.Literals([
  "packet_only",
  "real_files",
  "virtual_snapshot",
])
export type ExecutionWorkspaceKind = Schema.Schema.Type<
  typeof ExecutionWorkspaceKindSchema
>

export const ExecutionLocusSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
}).annotate({ parseOptions: { onExcessProperty: "error" } })
export type ExecutionLocus = Schema.Schema.Type<typeof ExecutionLocusSchema>

export const ExecutionHostProviderRefSchema = Schema.Struct({
  providerId: ExecutionHostProviderIdSchema,
  providerFingerprint: Sha256ContentAddress,
  declaredProviderFingerprint: Schema.optional(Sha256ContentAddress),
  locus: ExecutionLocusSchema,
})
export type ExecutionHostProviderRef = Schema.Schema.Type<
  typeof ExecutionHostProviderRefSchema
>

export const ExecutionConfinementClaimsSchema = Schema.Struct({
  filesystem: Schema.Literals(["ambient", "profile_enforced"]),
  network: Schema.Struct({
    direct: Schema.Literals(["ambient", "denied"]),
    hostCalls: Schema.Literals(["none", "brokered"]),
  }),
  process: Schema.Literals([
    "ambient",
    "profile_enforced",
    "namespace_isolated",
    "vm_isolated",
  ]),
  resources: Schema.Literals(["observed", "kernel_enforced"]),
  transport: Schema.Literal("local_authenticated"),
})
export type ExecutionConfinementClaims = Schema.Schema.Type<
  typeof ExecutionConfinementClaimsSchema
>

export const ExecutionConfinementRequirementSchema = Schema.Struct({
  minimumClass: ExecutionConfinementClassSchema,
  filesystem: Schema.Literals(["ambient", "profile_enforced"]),
  network: Schema.Struct({
    direct: Schema.Literals(["ambient", "denied"]),
    hostCalls: Schema.Literals(["none", "brokered"]),
  }),
  process: Schema.Literals([
    "ambient",
    "profile_enforced",
    "namespace_isolated",
    "vm_isolated",
  ]),
  resources: Schema.Literals(["observed", "kernel_enforced"]),
  acceptedCustodies: Schema.Array(ExecutionEvidenceCustodySchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Accepted evidence custodies must be ordered and unique.",
    ),
  ),
})
export type ExecutionConfinementRequirement = Schema.Schema.Type<
  typeof ExecutionConfinementRequirementSchema
>

export const ExecutionResourceLimitsSchema = Schema.Struct({
  memoryBytes: PositiveInteger,
  cpuMillis: PositiveInteger,
  diskBytes: PositiveInteger,
  processCount: PositiveInteger,
  openFileCount: PositiveInteger,
})
export type ExecutionResourceLimits = Schema.Schema.Type<
  typeof ExecutionResourceLimitsSchema
>

export const ExecutionWorkspaceLeaseLocusAffinitySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("any_compatible") }),
  Schema.Struct({
    kind: Schema.Literal("exact"),
    locus: ExecutionLocusSchema,
  }),
])

export const ExecutionWorkspaceLeaseRootSchema = Schema.Struct({
  folderRef: ExecutionWorkspaceFolderRefSchema,
  targetPath: AbsoluteLogicalPath,
  access: Schema.Literals(["read_only", "read_write"]),
})

export const ExecutionWorkspaceLeaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_WORKSPACE_LEASE_SCHEMA_VERSION),
  leaseId: ExecutionWorkspaceLeaseIdSchema,
  generation: PositiveInteger,
  ownerPrincipal: OwnerPrincipalRefSchema,
  spaceId: Schema.NullOr(ExecutionSpaceIdSchema),
  providerId: ExecutionHostProviderIdSchema,
  providerFingerprint: Sha256ContentAddress,
  workspaceKind: ExecutionWorkspaceKindSchema,
  roots: Schema.Array(ExecutionWorkspaceLeaseRootSchema),
  locusAffinity: ExecutionWorkspaceLeaseLocusAffinitySchema,
  compatibleConfinementClasses: Schema.Array(
    ExecutionConfinementClassSchema,
  ).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Compatible confinement classes must be ordered and unique.",
    ),
  ),
  leaseFingerprint: Sha256ContentAddress,
  issuedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
}).check(
  Schema.makeFilter((lease) => {
    if (Date.parse(lease.expiresAt) <= Date.parse(lease.issuedAt)) {
      return "A workspace lease must expire after it is issued."
    }
    if (lease.workspaceKind === "packet_only" && lease.roots.length > 0) {
      return "A packet-only workspace lease cannot contain roots."
    }
    if (lease.workspaceKind !== "packet_only" && lease.spaceId === null) {
      return "A non-packet workspace lease must name its Space."
    }
    const targets = lease.roots.map((root) => root.targetPath)
    return new Set(targets).size === targets.length
      ? undefined
      : "Workspace lease target paths must be unique."
  }),
)
export type ExecutionWorkspaceLease = Schema.Schema.Type<
  typeof ExecutionWorkspaceLeaseSchema
>

export const ExecutionCellTransportRequirementSchema = Schema.Struct({
  kind: Schema.Literal("authenticated_pipe"),
  protocolVersion: NonEmptyString,
})

const ExecutionCellLaunchRequestFieldsSchema = Schema.Struct({
  runtimePackSupplyTarget: Schema.optional(RuntimePackSupplyTargetSchema),
  taskPlaceBinding: Schema.optional(TaskPlaceBindingSchema),
  schemaVersion: Schema.Literal(EXECUTION_HOST_CONTRACT_SCHEMA_VERSION),
  launchId: ExecutionLaunchIdSchema,
  cellId: ExecutionCellIdSchema,
  ownerPrincipal: Schema.NullOr(OwnerPrincipalRefSchema),
  spaceId: Schema.NullOr(ExecutionSpaceIdSchema),
  executionIdentity: ExecutionLaunchIdentitySchema,
  ranIn: PlaceRunSchema,
  provider: ExecutionHostProviderRefSchema,
  selectedProfileId: ExecutionHostProfileIdSchema,
  selectedProfileFingerprint: Sha256ContentAddress,
  imageFingerprint: Sha256ContentAddress,
  authorityFingerprint: Sha256ContentAddress,
  hostCallGrantFingerprint: Sha256ContentAddress,
  place: PlaceProvenanceSchema,
  credentialGrants: Schema.Array(ExecutionAuthorityGrantRefSchema),
  egressPolicyRef: Schema.NullOr(ExecutionEgressPolicyRefSchema),
  hostAuthorityGrants: Schema.Array(ExecutionAuthorityGrantRefSchema),
  receiptChallengeFingerprint: Sha256ContentAddress,
  confinement: ExecutionConfinementRequirementSchema,
  resources: ExecutionResourceLimitsSchema,
  workspaceLease: Schema.NullOr(ExecutionWorkspaceLeaseSchema),
  transport: ExecutionCellTransportRequirementSchema,
  admission: Schema.Struct({
    nonce: NonEmptyString,
    oneTimeToken: NonEmptyString,
  }),
  networkPosture: Schema.optional(ExecutionNetworkPostureSchema),
  joinsCell: Schema.optional(ExecutionCellIdSchema),
  requestedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
})

const executionCellLaunchRequestInvariants = Schema.makeFilter(
  (request: typeof ExecutionCellLaunchRequestFieldsSchema.Type) => {
    if (Date.parse(request.expiresAt) <= Date.parse(request.requestedAt)) {
      return "An execution-cell launch request must expire after it is issued."
    }
    if (
      request.ranIn.isolation.kind === "own" &&
      (request.confinement.minimumClass !== "unconfined" ||
        request.confinement.filesystem !== "ambient" ||
        request.confinement.network.direct !== "ambient" ||
        request.confinement.process !== "ambient")
    ) {
      return "A launch in a person's own place runs with explicit unconfined physical truth."
    }
    if (
      request.networkPosture !== undefined &&
      request.ranIn.isolation.kind === "own"
    ) {
      return "A launch in a person's own place carries no network setting."
    }
    if (
      request.networkPosture === "direct" &&
      request.confinement.network.direct !== "ambient"
    ) {
      return "A direct-network launch requires a confinement requirement that admits direct network."
    }
    if (request.joinsCell !== undefined) {
      if (
        request.joinsCell === request.cellId &&
        request.taskPlaceBinding === undefined
      ) {
        return "A launch without its exact Task place binding joins a cell other than its own."
      }
      if (request.ranIn.isolation.kind === "own") {
        return "A launch in a person's own place joins no cell: its parent's copy is a folder on that computer."
      }
      if (
        request.workspaceLease !== null &&
        request.workspaceLease.roots.length > 0
      ) {
        return "A launch that joins a cell brings no folder copy of its own: it runs in the copy the cell holds."
      }
    }
    return undefined
  },
)

export const ExecutionCellLaunchRequestSchema =
  ExecutionCellLaunchRequestFieldsSchema.check(
    executionCellLaunchRequestInvariants,
  )
export type ExecutionCellLaunchRequest = Schema.Schema.Type<
  typeof ExecutionCellLaunchRequestSchema
>

export const PhysicalExecutionReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PHYSICAL_EXECUTION_RECEIPT_SCHEMA_VERSION),
  receiptId: PhysicalExecutionReceiptIdSchema,
  launchId: ExecutionLaunchIdSchema,
  cellId: ExecutionCellIdSchema,
  executionIdentity: ExecutionLaunchIdentitySchema,
  provider: ExecutionHostProviderRefSchema,
  confinementClass: ExecutionConfinementClassSchema,
  profileId: ExecutionHostProfileIdSchema,
  profileFingerprint: Sha256ContentAddress,
  ranIn: PlaceRunSchema,
  claims: ExecutionConfinementClaimsSchema,
  directNetwork: ExecutionDirectNetworkFactSchema,
  brokerEnforcement: ExecutionBrokerEnforcementFactSchema,
  network: Schema.optional(ExecutionNetworkFactSchema),
  credentialCustody: ExecutionCredentialCustodyFactSchema,
  place: PlaceProvenanceSchema,
  custody: ExecutionEvidenceCustodySchema,
  imageFingerprint: Sha256ContentAddress,
  authorityFingerprint: Sha256ContentAddress,
  workspaceLeaseFingerprint: Schema.NullOr(Sha256ContentAddress),
  admissionNonceFingerprint: Sha256ContentAddress,
  validatorFingerprint: Sha256ContentAddress,
  validatorEvidence: ExecutionValidatorEvidenceSchema,
  recovery: ExecutionRecoveryObservationSchema,
  validatedAt: IsoTimestamp,
}).check(
  Schema.makeFilter((receipt) => {
    if (receipt.custody !== "validator_constructed") {
      return "A receipt is constructed by the validator of the computer that ran the Attempt."
    }
    if (
      receipt.confinementClass === "kernel_confined" &&
      (receipt.claims.filesystem !== "profile_enforced" ||
        receipt.claims.process !== "profile_enforced")
    ) {
      return "Kernel-confined receipts require filesystem and process profile enforcement."
    }
    const own = receipt.ranIn.isolation.kind === "own"
    if (
      own &&
      (receipt.confinementClass !== "unconfined" ||
        receipt.claims.filesystem !== "ambient" ||
        receipt.claims.network.direct !== "ambient" ||
        receipt.claims.process !== "ambient" ||
        receipt.directNetwork !== "possible")
    ) {
      return "A receipt from a person's own place records unconfined physical truth and direct-network possibility."
    }
    if (
      !own &&
      (receipt.confinementClass === "unconfined" ||
        receipt.claims.process === "ambient")
    ) {
      return "A receipt that claims isolation records a confined run, never an unconfined or ambient-process one."
    }
    if (own && receipt.brokerEnforcement === "enforced") {
      return "A receipt from a person's own place cannot claim enforced broker mediation."
    }
    if (own !== (receipt.credentialCustody.holder === "own_logins")) {
      return "A person's own place runs with that person's own logins, and only there."
    }
    if (
      receipt.claims.network.direct === "denied" &&
      receipt.directNetwork === "possible"
    ) {
      return "A direct-network-denied receipt cannot claim direct-network possibility."
    }
    if (
      receipt.network?.posture === "direct" &&
      (own ||
        receipt.claims.network.direct !== "ambient" ||
        receipt.directNetwork !== "possible" ||
        receipt.brokerEnforcement === "enforced" ||
        receipt.network.egress !== "brokered_cooperative")
    ) {
      return "A direct-network receipt is isolated, claims and stamps direct-network possibility, and records cooperative brokered egress, never enforced."
    }
    if (receipt.credentialCustody.rawMaterialDelivered) {
      return "Physical receipts require that Outer-held credentials are never delivered."
    }
    if (
      receipt.confinementClass === "container_confined" &&
      receipt.claims.process !== "namespace_isolated"
    ) {
      return "Container-confined receipts require namespace isolation."
    }
    if (
      receipt.confinementClass === "vm_confined" &&
      receipt.claims.process !== "vm_isolated"
    ) {
      return "VM-confined receipts require VM isolation."
    }
    return undefined
  }),
)
export type PhysicalExecutionReceipt = Schema.Schema.Type<
  typeof PhysicalExecutionReceiptSchema
>

export const decodeExecutionWorkspaceLease = Schema.decodeUnknownSync(
  ExecutionWorkspaceLeaseSchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionCellLaunchRequest = Schema.decodeUnknownSync(
  ExecutionCellLaunchRequestSchema,
  { onExcessProperty: "error" },
)
export const decodePhysicalExecutionReceipt = Schema.decodeUnknownSync(
  PhysicalExecutionReceiptSchema,
  { onExcessProperty: "error" },
)
export function executionClaimsSatisfy(input: {
  readonly claims: ExecutionConfinementClaims
  readonly requirement: ExecutionConfinementRequirement
}) {
  const filesystemSatisfied =
    input.requirement.filesystem === "ambient" ||
    input.claims.filesystem === "profile_enforced"
  const networkSatisfied =
    (input.requirement.network.direct === "ambient" ||
      input.claims.network.direct === "denied") &&
    (input.requirement.network.hostCalls === "none" ||
      input.claims.network.hostCalls === "brokered")
  const processOrder = {
    ambient: 0,
    profile_enforced: 1,
    namespace_isolated: 2,
    vm_isolated: 3,
  } as const
  const processSatisfied =
    processOrder[input.claims.process] >=
    processOrder[input.requirement.process]
  const resourcesSatisfied =
    input.requirement.resources === "observed" ||
    input.claims.resources === "kernel_enforced"
  return (
    filesystemSatisfied &&
    networkSatisfied &&
    processSatisfied &&
    resourcesSatisfied
  )
}

export function executionReceiptSatisfies(input: {
  readonly receipt: PhysicalExecutionReceipt
  readonly requirement: ExecutionConfinementRequirement
}) {
  return (
    executionConfinementClassSatisfies({
      actual: input.receipt.confinementClass,
      minimum: input.requirement.minimumClass,
    }) &&
    input.requirement.acceptedCustodies.includes(input.receipt.custody) &&
    executionClaimsSatisfy({
      claims: input.receipt.claims,
      requirement: input.requirement,
    })
  )
}
