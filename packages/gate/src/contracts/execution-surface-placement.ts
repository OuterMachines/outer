import {
  PlaceCapabilitiesSchema,
  PlaceRequirementsSchema,
} from "@outer/gate/contracts/place-requirements"
import {
  ExecutionSurfaceManagedWorkloadSchema,
  type ExecutionSurfaceManagedWorkload,
} from "@outer/gate/contracts/execution-surface-workload"
export {
  ExecutionSurfaceManagedWorkloadSchema,
  type ExecutionSurfaceManagedWorkload,
} from "@outer/gate/contracts/execution-surface-workload"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import {
  ExecutionConfinementClaimsSchema,
  ExecutionConfinementClassSchema,
  ExecutionEvidenceCustodySchema,
  ExecutionWorkspaceKindSchema,
} from "@outer/gate/contracts/execution-host"
import {
  PlaceDeclarationSchema,
  WorkspaceIsolationOwnerSchema,
} from "@outer/gate/contracts/place"
import { FleetFactFrontierSchema } from "@outer/gate/contracts/fleet-fact"
import { FleetSeatedObjectRefSchema } from "@outer/gate/contracts/fleet-seat"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  RuntimePackCapabilityStateSchema,
  RuntimePackGuestDeliverySchema,
  RuntimePackGuestTargetSchema,
  RuntimePackRequirementProjectionSchema,
  RuntimePackRequirementPlanSchema,
} from "@outer/gate/contracts/runtime-packs"
import { Schema } from "effect"

export const EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION =
  "execution-surface-placement.v1" as const
export const EXECUTION_SURFACE_OFFER_SCHEMA_VERSION =
  "execution-surface-offer.v1" as const
export const EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION =
  "execution-surface-reservation.v1" as const

const BoundedIdentifierSchema = GatewayNonEmptyStringSchema.check(
  Schema.isMaxLength(4_096),
)
const IsoTimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Execution-surface placement timestamps must be canonical UTC instants."
  }),
)
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
const PositiveIntegerSchema = NonNegativeIntegerSchema.check(
  Schema.isGreaterThanOrEqualTo(1),
)

function orderedUnique(values: ReadonlyArray<string>) {
  return values.every(
    (value, index) => index === 0 || values[index - 1]! < value,
  )
}

const OrderedUniqueStringsSchema = Schema.Array(BoundedIdentifierSchema).check(
  Schema.makeFilter((values) =>
    orderedUnique(values)
      ? undefined
      : "Execution-surface string sets must be sorted and unique.",
  ),
)

export const ExecutionSurfaceAttemptBindingSchema = Schema.Struct({
  runtimePackRequirementPlan: Schema.optional(RuntimePackRequirementPlanSchema),
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION),
  bindingId: BoundedIdentifierSchema,
  operationRef: Schema.Struct({
    operationId: BoundedIdentifierSchema,
    operationHash: BoundedIdentifierSchema,
    rootId: BoundedIdentifierSchema,
    taskId: BoundedIdentifierSchema,
    attemptId: BoundedIdentifierSchema,
  }),
  taskSeat: Schema.Struct({
    seatId: BoundedIdentifierSchema,
    object: FleetSeatedObjectRefSchema,
    holderComputer: ComputerIdentityRefSchema,
    epoch: PositiveIntegerSchema,
    lawFrontier: FleetFactFrontierSchema,
  }),
  bindingContentAddress: GatewayContentAddressSchema,
})
  .check(
    Schema.makeFilter((binding) =>
      binding.taskSeat.object.family === "task" &&
      binding.taskSeat.object.objectId === binding.operationRef.taskId
        ? undefined
        : "Execution-surface binding requires the exact IAE Task seat.",
    ),
  )
  .annotate({ identifier: "ExecutionSurfaceAttemptBinding" })
export type ExecutionSurfaceAttemptBinding = Schema.Schema.Type<
  typeof ExecutionSurfaceAttemptBindingSchema
>

const ExecutionSurfaceRuntimePackVersionSchema =
  GatewayNonEmptyStringSchema.check(
    Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
  )

export const ExecutionSurfaceRuntimePackAvailabilitySchema = Schema.Struct({
  packId: RuntimePackRequirementProjectionSchema.fields.packId,
  version: Schema.NullOr(ExecutionSurfaceRuntimePackVersionSchema),
  mode: Schema.NullOr(Schema.Literals(["managed", "ambient"])),
  state: RuntimePackCapabilityStateSchema,
}).check(
  Schema.makeFilter((availability) =>
    availability.state !== "available" ||
    (availability.version !== null && availability.mode !== null)
      ? undefined
      : "Available runtime packs require an exact version and resolution mode.",
  ),
)

export type ExecutionSurfaceRuntimePackAvailability = Schema.Schema.Type<
  typeof ExecutionSurfaceRuntimePackAvailabilitySchema
>

export const ExecutionSurfaceRuntimePackAvailabilityListSchema = Schema.Array(
  ExecutionSurfaceRuntimePackAvailabilitySchema,
).check(
  Schema.makeFilter((values) =>
    orderedUnique(
      values.map(
        ({ packId, version, mode, state }) =>
          `${packId}\0${version ?? ""}\0${mode ?? ""}\0${state}`,
      ),
    )
      ? undefined
      : "Execution-surface runtime-pack availability must be sorted and unique.",
  ),
)

export const ExecutionSurfaceRuntimePackSupplyBoundarySchema = Schema.Literals([
  "full_computer",
  "managed_workload",
  "place_guest",
])
export type ExecutionSurfaceRuntimePackSupplyBoundary = Schema.Schema.Type<
  typeof ExecutionSurfaceRuntimePackSupplyBoundarySchema
>

export const ExecutionSurfaceRuntimePackGuestSupplySchema = Schema.Struct({
  guestTarget: RuntimePackGuestTargetSchema,
  delivery: RuntimePackGuestDeliverySchema,
})
export type ExecutionSurfaceRuntimePackGuestSupply = Schema.Schema.Type<
  typeof ExecutionSurfaceRuntimePackGuestSupplySchema
>

export function executionSurfaceRuntimePackGuestSupplyFailure(profile: {
  readonly runtimePackSupplyBoundary?: ExecutionSurfaceRuntimePackSupplyBoundary
  readonly runtimePackGuestSupply?: ExecutionSurfaceRuntimePackGuestSupply
}) {
  return (profile.runtimePackSupplyBoundary === "place_guest") ===
    (profile.runtimePackGuestSupply !== undefined)
    ? undefined
    : "Runtime-pack guest supply is required exactly when the supply boundary is place_guest."
}

const ExecutionSurfaceOfferProfileSchema = Schema.Struct({
  placeCapabilities: Schema.optional(PlaceCapabilitiesSchema),
  providerId: BoundedIdentifierSchema,
  providerFingerprint: GatewayContentAddressSchema,
  declaredProviderFingerprint: Schema.optional(GatewayContentAddressSchema),
  profileId: BoundedIdentifierSchema,
  profileFingerprint: GatewayContentAddressSchema,
  place: PlaceDeclarationSchema,
  confinementClass: ExecutionConfinementClassSchema,
  claims: ExecutionConfinementClaimsSchema,
  supportedCustodies: Schema.Array(ExecutionEvidenceCustodySchema),
  workspaceKinds: Schema.Array(ExecutionWorkspaceKindSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Execution-surface workspace kinds must be sorted and unique.",
    ),
  ),
  supportedWorkspaceIsolationOwners: Schema.Array(
    WorkspaceIsolationOwnerSchema,
  ).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Execution-surface workspace-isolation owners must be sorted and unique.",
    ),
  ),
  runtimePackAvailability: ExecutionSurfaceRuntimePackAvailabilityListSchema,
  runtimePackSupplyBoundary: Schema.optional(
    ExecutionSurfaceRuntimePackSupplyBoundarySchema,
  ),
  runtimePackGuestSupply: Schema.optional(
    ExecutionSurfaceRuntimePackGuestSupplySchema,
  ),
}).check(Schema.makeFilter(executionSurfaceRuntimePackGuestSupplyFailure))

const ExecutionSurfaceOfferUnsignedFields = {
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_OFFER_SCHEMA_VERSION),
  offerId: BoundedIdentifierSchema,
  generation: PositiveIntegerSchema,
  targetComputer: ComputerIdentityRefSchema,
  profile: ExecutionSurfaceOfferProfileSchema,
  capacity: Schema.Struct({
    maximumAttemptDurationMs: PositiveIntegerSchema,
    attempts: Schema.NullOr(NonNegativeIntegerSchema).annotate({
      description:
        "How many Attempts the host says this place can run at once; null when the host reports no limit.",
    }),
    attemptSize: Schema.Struct({
      cpuMillis: PositiveIntegerSchema,
      memoryBytes: PositiveIntegerSchema,
      storageBytes: PositiveIntegerSchema,
    }),
    observationContentAddress: GatewayContentAddressSchema,
    observedAt: IsoTimestampSchema,
  }),
  cost: Schema.Struct({
    costClass: Schema.Literals(["free", "reserved", "metered"]),
    currency: BoundedIdentifierSchema,
    priceMicrosPerHour: NonNegativeIntegerSchema,
  }),
  ownerPresence: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("not_required") }),
    Schema.Struct({
      kind: Schema.Literal("present"),
      leaseRef: BoundedIdentifierSchema,
      expiresAt: IsoTimestampSchema,
    }),
    Schema.Struct({ kind: Schema.Literal("absent") }),
  ]),
  lawFrontierDigest: GatewayContentAddressSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
} as const

export const ExecutionSurfaceOfferUnsignedSchema = Schema.Struct(
  ExecutionSurfaceOfferUnsignedFields,
)
  .check(
    Schema.makeFilter((offer) =>
      offer.expiresAt > offer.issuedAt &&
      offer.capacity.observedAt <= offer.issuedAt
        ? undefined
        : "Execution-surface offer and observation times are invalid.",
    ),
    Schema.makeFilter((offer) =>
      offer.ownerPresence.kind !== "present" ||
      (offer.ownerPresence.expiresAt > offer.issuedAt &&
        offer.ownerPresence.expiresAt <= offer.expiresAt)
        ? undefined
        : "Execution-surface presence must expire within the offer lifetime.",
    ),
  )
  .annotate({ identifier: "ExecutionSurfaceOfferUnsigned" })
export type ExecutionSurfaceOfferUnsigned = Schema.Schema.Type<
  typeof ExecutionSurfaceOfferUnsignedSchema
>

export const ExecutionSurfaceOfferSchema = Schema.Struct({
  ...ExecutionSurfaceOfferUnsignedFields,
  payloadSha256: GatewayContentAddressSchema,
})
  .check(
    Schema.makeFilter((offer) =>
      offer.expiresAt > offer.issuedAt &&
      offer.capacity.observedAt <= offer.issuedAt
        ? undefined
        : "Execution-surface offer and observation times are invalid.",
    ),
    Schema.makeFilter((offer) =>
      offer.ownerPresence.kind !== "present" ||
      (offer.ownerPresence.expiresAt > offer.issuedAt &&
        offer.ownerPresence.expiresAt <= offer.expiresAt)
        ? undefined
        : "Execution-surface presence must expire within the offer lifetime.",
    ),
  )
  .annotate({ identifier: "ExecutionSurfaceOffer" })
export type ExecutionSurfaceOffer = Schema.Schema.Type<
  typeof ExecutionSurfaceOfferSchema
>

export const ExecutionSurfaceRankingCriterionSchema = Schema.Literals([
  "seat_proximity",
  "cost",
  "presence_stability",
])
export type ExecutionSurfaceRankingCriterion = Schema.Schema.Type<
  typeof ExecutionSurfaceRankingCriterionSchema
>

export const ExecutionSurfacePlacementPolicySchema = Schema.Struct({
  placeRequirements: Schema.optional(Schema.Array(PlaceRequirementsSchema)),
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION),
  allowedCostClasses: Schema.Array(
    Schema.Literals(["free", "reserved", "metered"]),
  ).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      orderedUnique(values)
        ? undefined
        : "Allowed execution-surface cost classes must be sorted and unique.",
    ),
  ),
  maximumPriceMicrosPerHour: NonNegativeIntegerSchema,
  ranking: Schema.NonEmptyArray(ExecutionSurfaceRankingCriterionSchema).check(
    Schema.makeFilter((values) =>
      new Set(values).size === values.length
        ? undefined
        : "Execution-surface ranking criteria must be unique.",
    ),
  ),
  policyFingerprint: GatewayContentAddressSchema,
})
export type ExecutionSurfacePlacementPolicy = Schema.Schema.Type<
  typeof ExecutionSurfacePlacementPolicySchema
>

export const ExecutionSurfaceMissingPredicateCodeSchema = Schema.Literals([
  "binding_mismatch",
  "offer_not_yet_issued",
  "capacity_observation_future",
  "offer_expired",
  "seat_frontier_mismatch",
  "capacity_insufficient",
  "place_not_offered",
  "place_requirement_unsatisfied",
  "runtime_pack_unavailable",
  "owner_presence_missing",
  "cost_refused",
])
export type ExecutionSurfaceMissingPredicateCode = Schema.Schema.Type<
  typeof ExecutionSurfaceMissingPredicateCodeSchema
>

export const ExecutionSurfaceMissingPredicateSchema = Schema.Struct({
  offerId: BoundedIdentifierSchema,
  code: ExecutionSurfaceMissingPredicateCodeSchema,
  required: BoundedIdentifierSchema,
  observed: BoundedIdentifierSchema,
})
export type ExecutionSurfaceMissingPredicate = Schema.Schema.Type<
  typeof ExecutionSurfaceMissingPredicateSchema
>

const ExecutionSurfacePlacementResultSharedFields = {
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION),
  bindingContentAddress: GatewayContentAddressSchema,
  policyFingerprint: GatewayContentAddressSchema,
  consideredOfferIds: OrderedUniqueStringsSchema,
  decidedAt: IsoTimestampSchema,
  contentAddress: GatewayContentAddressSchema,
} as const

export const ExecutionSurfaceSelectedOfferProposalSchema = Schema.Struct({
  ...ExecutionSurfacePlacementResultSharedFields,
  kind: Schema.Literal("selected_offer"),
  proposalId: BoundedIdentifierSchema,
  selectedOffer: Schema.Struct({
    offerId: BoundedIdentifierSchema,
    generation: PositiveIntegerSchema,
    payloadSha256: GatewayContentAddressSchema,
    targetComputer: ComputerIdentityRefSchema,
    providerId: BoundedIdentifierSchema,
    providerFingerprint: GatewayContentAddressSchema,
    declaredProviderFingerprint: Schema.optional(GatewayContentAddressSchema),
    profileId: BoundedIdentifierSchema,
    profileFingerprint: GatewayContentAddressSchema,
  }),
  refusals: Schema.Array(ExecutionSurfaceMissingPredicateSchema),
}).annotate({ identifier: "ExecutionSurfaceSelectedOfferProposal" })
export type ExecutionSurfaceSelectedOfferProposal = Schema.Schema.Type<
  typeof ExecutionSurfaceSelectedOfferProposalSchema
>

export const ExecutionSurfaceMissingPredicatesResultSchema = Schema.Struct({
  ...ExecutionSurfacePlacementResultSharedFields,
  kind: Schema.Literal("missing_predicates"),
  missingPredicates: Schema.NonEmptyArray(
    ExecutionSurfaceMissingPredicateSchema,
  ),
}).annotate({ identifier: "ExecutionSurfaceMissingPredicatesResult" })
export type ExecutionSurfaceMissingPredicatesResult = Schema.Schema.Type<
  typeof ExecutionSurfaceMissingPredicatesResultSchema
>

export const ExecutionSurfacePlacementResultSchema = Schema.Union([
  ExecutionSurfaceSelectedOfferProposalSchema,
  ExecutionSurfaceMissingPredicatesResultSchema,
])
export type ExecutionSurfacePlacementResult = Schema.Schema.Type<
  typeof ExecutionSurfacePlacementResultSchema
>

export const ExecutionSurfaceResourceQuantitiesSchema = Schema.Struct({
  cpuMillis: PositiveIntegerSchema,
  memoryBytes: PositiveIntegerSchema,
  storageBytes: PositiveIntegerSchema,
  concurrentAttempts: PositiveIntegerSchema,
  maximumDurationMs: PositiveIntegerSchema,
}).annotate({ identifier: "ExecutionSurfaceResourceQuantities" })
export type ExecutionSurfaceResourceQuantities = Schema.Schema.Type<
  typeof ExecutionSurfaceResourceQuantitiesSchema
>

export const ExecutionSurfaceOfferRefSchema = Schema.Struct({
  confinementClass: Schema.optional(ExecutionConfinementClassSchema),
  runtimePackSupplyBoundary: Schema.optional(
    ExecutionSurfaceRuntimePackSupplyBoundarySchema,
  ),
  runtimePackGuestSupply: Schema.optional(
    ExecutionSurfaceRuntimePackGuestSupplySchema,
  ),
  offerId: BoundedIdentifierSchema,
  generation: PositiveIntegerSchema,
  payloadSha256: GatewayContentAddressSchema,
  targetComputer: ComputerIdentityRefSchema,
  providerId: BoundedIdentifierSchema,
  providerFingerprint: GatewayContentAddressSchema,
  declaredProviderFingerprint: Schema.optional(GatewayContentAddressSchema),
  profileId: BoundedIdentifierSchema,
  profileFingerprint: GatewayContentAddressSchema,
  capacityObservationContentAddress: GatewayContentAddressSchema,
  lawFrontierDigest: GatewayContentAddressSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
})
  .check(
    Schema.makeFilter((ref) =>
      executionSurfaceRuntimePackGuestSupplyFailure(ref),
    ),
  )
  .annotate({ identifier: "ExecutionSurfaceOfferRef" })
export type ExecutionSurfaceOfferRef = Schema.Schema.Type<
  typeof ExecutionSurfaceOfferRefSchema
>

export const ExecutionSurfaceReservationRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION),
  reservationId: BoundedIdentifierSchema,
  idempotencyKey: BoundedIdentifierSchema,
  binding: ExecutionSurfaceAttemptBindingSchema,
  proposal: ExecutionSurfaceSelectedOfferProposalSchema,
  offer: ExecutionSurfaceOfferSchema,
  resources: ExecutionSurfaceResourceQuantitiesSchema,
  requestedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  requestContentAddress: GatewayContentAddressSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.proposal.bindingContentAddress ===
      request.binding.bindingContentAddress
        ? undefined
        : "An execution-surface reservation must bind the exact Attempt and proposal.",
    ),
    Schema.makeFilter((request) => {
      const selected = request.proposal.selectedOffer
      const offer = request.offer
      return selected.offerId === offer.offerId &&
        selected.generation === offer.generation &&
        selected.payloadSha256 === offer.payloadSha256 &&
        selected.targetComputer.computerId ===
          offer.targetComputer.computerId &&
        selected.providerId === offer.profile.providerId &&
        selected.providerFingerprint === offer.profile.providerFingerprint &&
        selected.declaredProviderFingerprint ===
          offer.profile.declaredProviderFingerprint &&
        selected.profileId === offer.profile.profileId &&
        selected.profileFingerprint === offer.profile.profileFingerprint
        ? undefined
        : "An execution-surface reservation must bind the selected signed offer exactly."
    }),
    Schema.makeFilter((request) =>
      request.requestedAt >= request.proposal.decidedAt &&
      request.requestedAt >= request.offer.issuedAt &&
      request.requestedAt <= request.offer.expiresAt &&
      request.expiresAt > request.requestedAt &&
      Date.parse(request.expiresAt) - Date.parse(request.requestedAt) <=
        request.resources.maximumDurationMs
        ? undefined
        : "An execution-surface reservation must acquire a current offer and stay within its admitted Attempt duration.",
    ),
    Schema.makeFilter((request) =>
      request.resources.maximumDurationMs <=
      request.offer.capacity.maximumAttemptDurationMs
        ? undefined
        : "An execution-surface reservation cannot outlast the offer's longest Attempt.",
    ),
  )
  .annotate({ identifier: "ExecutionSurfaceReservationRequest" })
export type ExecutionSurfaceReservationRequest = Schema.Schema.Type<
  typeof ExecutionSurfaceReservationRequestSchema
>

const ExecutionSurfaceReservationResultSharedFields = {
  schemaVersion: Schema.Literal(EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION),
  reservationId: BoundedIdentifierSchema,
  idempotencyKey: BoundedIdentifierSchema,
  requestContentAddress: GatewayContentAddressSchema,
  observedAt: IsoTimestampSchema,
} as const

export const ExecutionSurfaceReservationReceiptSchema = Schema.Struct({
  runtimePackRequirementPlan: Schema.optional(RuntimePackRequirementPlanSchema),
  ...ExecutionSurfaceReservationResultSharedFields,
  kind: Schema.Literal("reserved"),
  proposalContentAddress: GatewayContentAddressSchema,
  bindingContentAddress: GatewayContentAddressSchema,
  offer: ExecutionSurfaceOfferRefSchema,
  operationRef: ExecutionSurfaceAttemptBindingSchema.fields.operationRef,
  taskSeat: ExecutionSurfaceAttemptBindingSchema.fields.taskSeat,
  resources: ExecutionSurfaceResourceQuantitiesSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  receiptContentAddress: GatewayContentAddressSchema,
}).annotate({ identifier: "ExecutionSurfaceReservationReceipt" })
export type ExecutionSurfaceReservationReceipt = Schema.Schema.Type<
  typeof ExecutionSurfaceReservationReceiptSchema
>

export const ExecutionSurfaceReservationRefusalCodeSchema = Schema.Literals([
  "invalid_request",
  "proposal_mismatch",
  "target_mismatch",
  "stale_offer",
  "offer_expired",
  "presence_expired",
  "seat_epoch_drift",
  "law_frontier_drift",
  "capacity_overcommitted",
  "reservation_expired",
  "idempotency_conflict",
])
export type ExecutionSurfaceReservationRefusalCode = Schema.Schema.Type<
  typeof ExecutionSurfaceReservationRefusalCodeSchema
>

export const ExecutionSurfaceReservationRefusalSchema = Schema.Struct({
  ...ExecutionSurfaceReservationResultSharedFields,
  kind: Schema.Literal("refused"),
  code: ExecutionSurfaceReservationRefusalCodeSchema,
  message: BoundedIdentifierSchema,
  refusalContentAddress: GatewayContentAddressSchema,
}).annotate({ identifier: "ExecutionSurfaceReservationRefusal" })
export type ExecutionSurfaceReservationRefusal = Schema.Schema.Type<
  typeof ExecutionSurfaceReservationRefusalSchema
>

export const ExecutionSurfaceReservationResultSchema = Schema.Union([
  ExecutionSurfaceReservationReceiptSchema,
  ExecutionSurfaceReservationRefusalSchema,
])
export type ExecutionSurfaceReservationResult = Schema.Schema.Type<
  typeof ExecutionSurfaceReservationResultSchema
>

export const decodeExecutionSurfaceAttemptBinding = Schema.decodeUnknownSync(
  ExecutionSurfaceAttemptBindingSchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionSurfaceOffer = Schema.decodeUnknownSync(
  ExecutionSurfaceOfferSchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionSurfacePlacementPolicy = Schema.decodeUnknownSync(
  ExecutionSurfacePlacementPolicySchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionSurfacePlacementResult = Schema.decodeUnknownSync(
  ExecutionSurfacePlacementResultSchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionSurfaceReservationRequest =
  Schema.decodeUnknownSync(ExecutionSurfaceReservationRequestSchema, {
    onExcessProperty: "error",
  })
export const decodeExecutionSurfaceReservationResult = Schema.decodeUnknownSync(
  ExecutionSurfaceReservationResultSchema,
  {
    onExcessProperty: "error",
  },
)
