import {
  placeRequirementMismatches,
  type SpaceVmSize,
} from "@outer/gate/contracts/place-requirements"
import { spaceVmSizeAttemptCapacity } from "#outer/execution-host/space-vm-size"
import {
  compareCanonicalText,
  canonicalJson as sharedCanonicalJson,
} from "@outer/utils/canonical-json"
import { type RuntimePackRequirementPlan } from "@outer/gate/contracts/runtime-packs"
import {
  EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION,
  decodeExecutionSurfaceAttemptBinding,
  decodeExecutionSurfacePlacementPolicy,
  decodeExecutionSurfacePlacementResult,
  type ExecutionSurfaceAttemptBinding,
  type ExecutionSurfaceMissingPredicate,
  type ExecutionSurfaceOffer,
  type ExecutionSurfacePlacementPolicy,
  type ExecutionSurfaceRankingCriterion,
} from "@outer/gate/contracts"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import type { DeclaredJobPeerReply } from "@outer/gate/contracts/space-resources/job-peer"
import type { ProgramJobCommand } from "@outer/services/sandbox/runner"
import type { TaskPlaceChoice } from "@outer/gate/contracts/place"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  EXECUTION_DIRECT_NETWORK_DEVICE,
  executionClaimsSatisfy,
  executionConfinementClassSatisfies,
  type ExecutionConfinementClass,
  type ExecutionConfinementRequirement,
  type ExecutionWorkspaceKind,
} from "@outer/gate/contracts/execution-host"
import type { WorkspaceIsolationOwner } from "@outer/gate/contracts/place"
import {
  joinExecutionConfinementRequirements,
  UNCONSTRAINED_EXECUTION_REQUIREMENT,
} from "@outer/services/execution-host"
import { Effect } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import {
  pluginVmSetupRunsOnGuest,
  type VmSetupGuestInstallSource,
} from "#outer/vm-setup/plugin-sources"
import { suppliedByGuestRuntime } from "#outer/execution-host/attempt-api-client"
import type { AttemptPlacement } from "#outer/execution-host/surface-selection-service"

const EXECUTION_SURFACE_TASK_PREPARATION_SCHEMA_VERSION =
  "outer.execution-surface-task-preparation.v1" as const
export const EXECUTION_SURFACE_ATTEMPT_BINDING_SCHEMA_VERSION =
  "outer.execution-surface-attempt-binding.v1" as const
const EXECUTION_SURFACE_PLACEMENT_POLICY_SCHEMA_VERSION =
  "outer.execution-surface-placement-policy.v1" as const
export const EXECUTION_SURFACE_SELECTED_OFFER_SCHEMA_VERSION =
  "outer.execution-surface-selected-offer.v1" as const

type AttemptPlacementOperation = {
  readonly operationId: string
  readonly operationHash: string
  readonly address: {
    readonly rootId: string
    readonly taskId: string
    readonly attemptId: string
  }
}

type TaskPreparationPlacementBinding = {
  readonly schemaVersion: typeof EXECUTION_SURFACE_TASK_PREPARATION_SCHEMA_VERSION
  readonly bindingId: string
  readonly bindingContentAddress: string
  readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
  readonly operationRef: { readonly rootId: string; readonly taskId: string }
  readonly taskSeat: ExecutionSurfaceAttemptBinding["taskSeat"]
}

type PlacementBinding =
  | ExecutionSurfaceAttemptBinding
  | TaskPreparationPlacementBinding

function placementBindingNamespace(binding: PlacementBinding) {
  return binding.schemaVersion ===
    EXECUTION_SURFACE_TASK_PREPARATION_SCHEMA_VERSION
    ? EXECUTION_SURFACE_TASK_PREPARATION_SCHEMA_VERSION
    : EXECUTION_SURFACE_ATTEMPT_BINDING_SCHEMA_VERSION
}

export function joinTaskPreparationPlacementBinding(input: {
  readonly taskRef: TaskPreparationPlacementBinding["operationRef"]
  readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
  readonly taskSeat: ExecutionSurfaceAttemptBinding["taskSeat"]
}) {
  const body = {
    schemaVersion: EXECUTION_SURFACE_TASK_PREPARATION_SCHEMA_VERSION,
    bindingId: `execution-surface-preparation:${input.taskRef.taskId}`,
    runtimePackRequirementPlan: input.runtimePackRequirementPlan,
    operationRef: input.taskRef,
    taskSeat: {
      seatId: input.taskSeat.seatId,
      object: input.taskSeat.object,
      holderComputer: input.taskSeat.holderComputer,
      epoch: input.taskSeat.epoch,
      lawFrontier: input.taskSeat.lawFrontier,
    },
  }
  return executionSurfacePlacementContentAddress(body.schemaVersion, body).pipe(
    Effect.map(
      (bindingContentAddress): TaskPreparationPlacementBinding => ({
        ...body,
        bindingContentAddress,
      }),
    ),
  )
}

const ordered = (values: ReadonlyArray<string>) => [...new Set(values)].sort()

export function executionSurfacePlacementContentAddress(
  namespace: string,
  value: GatewayUnknownValue,
) {
  return sha256Hex([sharedCanonicalJson([namespace, value])]).pipe(
    Effect.map((digest): `sha256:${string}` => `sha256:${digest}`),
  )
}

export function joinCapabilityPlacementBinding(input: {
  readonly bindingId: string
  readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
  readonly operation: AttemptPlacementOperation
  readonly taskSeat: ExecutionSurfaceAttemptBinding["taskSeat"]
}) {
  const body = {
    schemaVersion: EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION,
    bindingId: input.bindingId,
    runtimePackRequirementPlan: input.runtimePackRequirementPlan,
    operationRef: {
      operationId: input.operation.operationId,
      operationHash: input.operation.operationHash,
      rootId: input.operation.address.rootId,
      taskId: input.operation.address.taskId,
      attemptId: input.operation.address.attemptId,
    },
    taskSeat: {
      seatId: input.taskSeat.seatId,
      object: input.taskSeat.object,
      holderComputer: input.taskSeat.holderComputer,
      epoch: input.taskSeat.epoch,
      lawFrontier: input.taskSeat.lawFrontier,
    },
  }
  return executionSurfacePlacementContentAddress(
    EXECUTION_SURFACE_ATTEMPT_BINDING_SCHEMA_VERSION,
    body,
  ).pipe(
    Effect.flatMap((bindingContentAddress) =>
      Effect.try(() =>
        decodeExecutionSurfaceAttemptBinding({
          ...body,
          bindingContentAddress,
        }),
      ),
    ),
  )
}

export function makeExecutionSurfacePlacementPolicy(
  input: Omit<
    ExecutionSurfacePlacementPolicy,
    "schemaVersion" | "policyFingerprint"
  >,
) {
  const body = {
    schemaVersion: EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION,
    allowedCostClasses: ordered(input.allowedCostClasses),
    maximumPriceMicrosPerHour: input.maximumPriceMicrosPerHour,
    ranking: input.ranking,
  }
  if (input.placeRequirements !== undefined)
    Object.assign(body, {
      placeRequirements: input.placeRequirements,
    })
  return executionSurfacePlacementContentAddress(
    EXECUTION_SURFACE_PLACEMENT_POLICY_SCHEMA_VERSION,
    body,
  ).pipe(
    Effect.flatMap((policyFingerprint) =>
      Effect.try(() =>
        decodeExecutionSurfacePlacementPolicy({
          ...body,
          policyFingerprint,
        }),
      ),
    ),
  )
}

function missing(
  offerId: string,
  code: ExecutionSurfaceMissingPredicate["code"],
  required: string,
  observed: string,
): ExecutionSurfaceMissingPredicate {
  return { offerId, code, required, observed }
}

function placementMatchesSeat(input: {
  readonly placement: AttemptPlacement
  readonly binding: PlacementBinding
}) {
  const { placement, binding } = input
  const seatScope = binding.taskSeat.object.scope
  return (
    binding.taskSeat.object.family === "task" &&
    binding.taskSeat.object.objectId === binding.operationRef.taskId &&
    seatScope.kind === "space" &&
    seatScope.space.spaceId === placement.spaceId
  )
}

type VmSetupGuestInstallSourceDecision = {
  readonly offerIds: ReadonlyArray<string>
  readonly packId: string
  readonly entrypoint: string
  readonly source: VmSetupGuestInstallSource | null
}

type ExecutionWorkspacePreparationDeclaration = {
  readonly workspaceIsolationOwner: WorkspaceIsolationOwner
  readonly workspaceKinds: ReadonlyArray<ExecutionWorkspaceKind>
  readonly compatibleConfinementClasses: ReadonlyArray<ExecutionConfinementClass>
}

type OfferNeed = {
  readonly binding: Pick<
    ExecutionSurfaceAttemptBinding,
    "runtimePackRequirementPlan"
  >
  readonly place: TaskPlaceChoice
  readonly localComputerId?: string | undefined
  readonly placeRequirements: ExecutionSurfacePlacementPolicy["placeRequirements"]
  readonly artifact?: ExecutionConfinementRequirement | undefined
  readonly directNetworkPosture?: boolean
  readonly directNetworkRequired?: boolean
  readonly workspace?: ExecutionWorkspacePreparationDeclaration | undefined
}

type SelectionNeed = OfferNeed & {
  readonly placement: AttemptPlacement
  readonly binding: PlacementBinding
  readonly costs: Pick<
    ExecutionSurfacePlacementPolicy,
    "allowedCostClasses" | "maximumPriceMicrosPerHour"
  >
  readonly decidedAt: string
  readonly vmSize?: SpaceVmSize | null
  readonly vmSetupGuestInstallSources?: ReadonlyArray<VmSetupGuestInstallSourceDecision>
  readonly room?: (offer: ExecutionSurfaceOffer) => number | null
}

type ShortlistNeed = Omit<SelectionNeed, "binding"> & {
  readonly lawFrontierDigest: string
  readonly binding: OfferNeed["binding"]
}

type AttemptNeed =
  | (ShortlistNeed & { readonly stage: "shortlist" })
  | (OfferNeed & { readonly stage: "launch" })
  | (SelectionNeed & { readonly stage: "select" })

const DIRECT_NETWORK_UNAVAILABLE = "direct_network"

function isolatedPlaceFloor(input: {
  readonly acceptedCustodies: ExecutionConfinementRequirement["acceptedCustodies"]
  readonly directNetwork: boolean
}): ExecutionConfinementRequirement {
  return {
    minimumClass: "kernel_confined",
    filesystem: "profile_enforced",
    network: {
      direct: input.directNetwork ? "ambient" : "denied",
      hostCalls: "brokered",
    },
    process: "profile_enforced",
    resources: "observed",
    acceptedCustodies: input.acceptedCustodies,
  }
}

export function attemptRequirement(input: {
  readonly artifact?: ExecutionConfinementRequirement | undefined
  readonly asOwner: boolean
  readonly directNetwork: boolean
}) {
  const requested = input.artifact ?? UNCONSTRAINED_EXECUTION_REQUIREMENT
  return input.asOwner
    ? Effect.succeed(requested)
    : joinExecutionConfinementRequirements(
        requested,
        isolatedPlaceFloor({
          acceptedCustodies: requested.acceptedCustodies,
          directNetwork: input.directNetwork,
        }),
      )
}

function servesPlacement(offer: ExecutionSurfaceOffer, packet: boolean) {
  return packet
    ? offer.profile.workspaceKinds.includes("packet_only")
    : offer.profile.workspaceKinds.some((kind) => kind !== "packet_only")
}

function offerHostsPlace(
  offer: ExecutionSurfaceOffer,
  need: Pick<OfferNeed, "place" | "localComputerId">,
) {
  const choice = need.place
  return (
    offer.profile.place.placeId === choice.placeId &&
    (choice.host === undefined ||
      offer.targetComputer.computerId === choice.host.computerId) &&
    (need.localComputerId === undefined ||
      offer.targetComputer.computerId === need.localComputerId)
  )
}

function workspaceFits(
  offer: ExecutionSurfaceOffer,
  declaration: ExecutionWorkspacePreparationDeclaration,
) {
  return (
    offer.profile.supportedWorkspaceIsolationOwners.includes(
      declaration.workspaceIsolationOwner,
    ) &&
    declaration.workspaceKinds.some((kind) =>
      offer.profile.workspaceKinds.includes(kind),
    ) &&
    declaration.compatibleConfinementClasses.includes(
      offer.profile.confinementClass,
    )
  )
}

function offerRefusals(offer: ExecutionSurfaceOffer, need: AttemptNeed) {
  return Effect.gen(function* () {
    const { binding } = need
    const failures: Array<ExecutionSurfaceMissingPredicate> = []
    const reject = (
      code: ExecutionSurfaceMissingPredicate["code"],
      required: string,
      observed: string,
    ) => failures.push(missing(offer.offerId, code, required, observed))
    if (
      (need.stage === "select" &&
        need.placement.coLocate === true &&
        offer.targetComputer.computerId !==
          need.binding.taskSeat.holderComputer.computerId) ||
      !offerHostsPlace(offer, need) ||
      (need.stage !== "launch" &&
        !servesPlacement(offer, need.placement.packet))
    ) {
      reject(
        "place_not_offered",
        need.place.placeId,
        offer.profile.place.placeId,
      )
      return failures
    }
    if (need.stage !== "launch") {
      const { decidedAt } = need
      const law =
        need.stage === "select"
          ? need.binding.taskSeat.lawFrontier.lawFrontierDigest
          : need.lawFrontierDigest
      if (offer.issuedAt > decidedAt)
        reject("offer_not_yet_issued", `<=${decidedAt}`, offer.issuedAt)
      if (offer.capacity.observedAt > decidedAt)
        reject(
          "capacity_observation_future",
          `<=${decidedAt}`,
          offer.capacity.observedAt,
        )
      if (offer.expiresAt <= decidedAt)
        reject("offer_expired", `>${decidedAt}`, offer.expiresAt)
      if (offer.lawFrontierDigest !== law)
        reject("seat_frontier_mismatch", law, offer.lawFrontierDigest)
      const sized = spaceVmSizeAttemptCapacity({
        vmSize: need.vmSize ?? null,
        confinementClass: offer.profile.confinementClass,
        placeCapabilities: offer.profile.placeCapabilities,
      })
      const requiredSlots = sized?.slots ?? 1
      const room = need.room?.(offer) ?? null
      if (room !== null && room < requiredSlots)
        reject(
          "capacity_insufficient",
          `attempts:${requiredSlots}`,
          `attempts:${room}`,
        )
      if (sized !== null && !sized.fits)
        reject(
          "capacity_insufficient",
          `vmSize:${sized.cpuMillis}m/${sized.memoryBytes}`,
          `maximumAttemptCapacity:${offer.profile.placeCapabilities?.maximumAttemptCapacity?.cpuMillis ?? 0}m/${offer.profile.placeCapabilities?.maximumAttemptCapacity?.memoryBytes ?? 0}`,
        )
    }
    for (const placeRequirements of [
      binding.runtimePackRequirementPlan?.placeRequirements,
      ...(need.placeRequirements ?? []),
    ]) {
      if (placeRequirements === undefined) continue
      for (const mismatch of placeRequirementMismatches({
        requirements: placeRequirements,
        computerId: offer.targetComputer.computerId,
        ...offer.profile,
      }))
        reject(
          "place_requirement_unsatisfied",
          mismatch.required,
          mismatch.observed,
        )
    }
    const asOwner = offer.profile.confinementClass === "unconfined"
    const directNetwork =
      need.directNetworkRequired === true || need.directNetworkPosture === true
    if (
      need.directNetworkRequired === true &&
      offer.profile.claims.network.direct !== "ambient"
    )
      reject(
        "place_requirement_unsatisfied",
        DIRECT_NETWORK_UNAVAILABLE,
        `network:${offer.profile.claims.network.direct}`,
      )
    if (
      need.stage === "launch" &&
      need.directNetworkPosture === true &&
      offer.profile.claims.network.direct !== "ambient" &&
      !(offer.profile.placeCapabilities?.devices ?? []).includes(
        EXECUTION_DIRECT_NETWORK_DEVICE,
      )
    )
      reject(
        "place_requirement_unsatisfied",
        DIRECT_NETWORK_UNAVAILABLE,
        `network:${offer.profile.claims.network.direct}`,
      )
    const requirement = yield* attemptRequirement({
      artifact: need.artifact,
      asOwner,
      directNetwork,
    }).pipe(
      Effect.catch(() =>
        Effect.succeed<ExecutionConfinementRequirement | null>(null),
      ),
    )
    if (requirement === null)
      reject(
        "place_requirement_unsatisfied",
        "custody:compatible",
        "custody:conflict",
      )
    else {
      if (
        !executionConfinementClassSatisfies({
          actual: offer.profile.confinementClass,
          minimum: requirement.minimumClass,
        })
      )
        reject(
          "place_requirement_unsatisfied",
          `confinement:${requirement.minimumClass}`,
          `confinement:${offer.profile.confinementClass}`,
        )
      if (
        !executionClaimsSatisfy({
          claims: offer.profile.claims,
          requirement,
        })
      )
        reject(
          "place_requirement_unsatisfied",
          "claims:required",
          "claims:insufficient",
        )
      if (
        !offer.profile.supportedCustodies.some((custody) =>
          requirement.acceptedCustodies.includes(custody),
        )
      )
        reject(
          "place_requirement_unsatisfied",
          `custody:${requirement.acceptedCustodies.join(",")}`,
          `custody:${offer.profile.supportedCustodies.join(",")}`,
        )
    }
    if (need.workspace !== undefined && !workspaceFits(offer, need.workspace))
      reject(
        "place_requirement_unsatisfied",
        `workspace:${need.workspace.workspaceIsolationOwner}`,
        `workspace:${offer.profile.supportedWorkspaceIsolationOwners.join(",")}`,
      )
    if (need.stage === "launch") return failures
    const { decidedAt, costs } = need
    for (const requiredPack of binding.runtimePackRequirementPlan
      ?.requirements ?? []) {
      if (offer.profile.runtimePackSupplyBoundary === "place_guest") {
        if (suppliedByGuestRuntime(requiredPack)) continue
        const guestTarget = offer.profile.runtimePackGuestSupply?.guestTarget
        const source =
          guestTarget === undefined
            ? null
            : (need.vmSetupGuestInstallSources?.find(
                (decision) =>
                  decision.offerIds.includes(offer.offerId) &&
                  decision.packId === requiredPack.packId &&
                  decision.entrypoint === requiredPack.entrypoint,
              )?.source ?? null)
        if (source === null)
          reject(
            "runtime_pack_unavailable",
            `${requiredPack.packId}@${requiredPack.versionRange}:${requiredPack.entrypoint}`,
            guestTarget === undefined || pluginVmSetupRunsOnGuest(guestTarget)
              ? "not installed by a plugin's VM setup section"
              : `no ${guestTarget.platform} build to copy into the guest and no plugin's VM setup section names it`,
          )
        continue
      }
      const offered = offer.profile.runtimePackAvailability.filter(
        (pack) => pack.packId === requiredPack.packId,
      )
      const available = offered.find(
        (pack) =>
          pack.version !== null &&
          ["available", "acquisition_required", "acquiring"].includes(
            pack.state,
          ) &&
          Bun.semver.satisfies(pack.version, requiredPack.versionRange),
      )
      if (!available)
        reject(
          "runtime_pack_unavailable",
          `${requiredPack.packId}@${requiredPack.versionRange}:${requiredPack.entrypoint}`,
          offered.length === 0
            ? "absent on selected surface"
            : `${offered
                .map((pack) =>
                  pack.version === null
                    ? pack.state
                    : `${pack.state}@${pack.version}`,
                )
                .join(",")} on selected surface`,
        )
    }
    if (
      !need.placement.packet &&
      (offer.ownerPresence.kind !== "present" ||
        offer.ownerPresence.expiresAt <= decidedAt)
    )
      reject("owner_presence_missing", "present", offer.ownerPresence.kind)
    if (
      !costs.allowedCostClasses.includes(offer.cost.costClass) ||
      offer.cost.priceMicrosPerHour > costs.maximumPriceMicrosPerHour
    )
      reject(
        "cost_refused",
        `${costs.allowedCostClasses.join(",")}<=${costs.maximumPriceMicrosPerHour}`,
        `${offer.cost.costClass}:${offer.cost.priceMicrosPerHour}`,
      )
    return failures
  })
}

export function offersHostingPlace(
  offers: ReadonlyArray<ExecutionSurfaceOffer>,
  need: Pick<SelectionNeed, "place" | "localComputerId" | "placement">,
) {
  return offers.filter(
    (offer) =>
      offerHostsPlace(offer, need) &&
      servesPlacement(offer, need.placement.packet),
  )
}

function rankingValue(
  criterion: ExecutionSurfaceRankingCriterion,
  offer: ExecutionSurfaceOffer,
  binding: PlacementBinding,
) {
  switch (criterion) {
    case "seat_proximity":
      return offer.targetComputer.computerId ===
        binding.taskSeat.holderComputer.computerId
        ? 0
        : 1
    case "cost":
      return offer.cost.priceMicrosPerHour
    case "presence_stability":
      return offer.ownerPresence.kind === "present"
        ? -Date.parse(offer.ownerPresence.expiresAt)
        : Number.MAX_SAFE_INTEGER
    default: {
      const exhaustive: never = criterion
      return exhaustive
    }
  }
}

function firstOffer<T>(
  offers: ReadonlyArray<T>,
  rank: (
    offer: T,
    index: number,
  ) => {
    readonly criteria: ReadonlyArray<number | bigint>
    readonly id: string
    readonly generation: number
  },
) {
  return offers
    .map((offer, index) => ({ offer, ...rank(offer, index) }))
    .sort((left, right) => {
      for (const [index, value] of left.criteria.entries()) {
        const other = right.criteria[index]!
        if (value < other) return -1
        if (value > other) return 1
      }
      return (
        compareCanonicalText(left.id, right.id) ||
        left.generation - right.generation
      )
    })[0]?.offer
}

type JobCandidate = {
  readonly target: DeclaredJobRequest["executor"]
  readonly place: {
    readonly name: string
    readonly gpu?:
      | { readonly device: string; readonly name: string }
      | undefined
  }
  readonly offered: Extract<DeclaredJobPeerReply, { kind: "offer" }>
}

type JobPlacement = {
  readonly stage: "declared_job"
  readonly offers: ReadonlyArray<JobCandidate | null>
  readonly binding: ExecutionSurfaceAttemptBinding
  readonly command: Pick<
    ProgramJobCommand,
    "placement" | "require" | "prefer" | "resources"
  >
  readonly ordered: boolean
  readonly pinnedBytes: bigint
  readonly localBytes: ReadonlyMap<string, bigint>
}

function chooseJob(input: JobPlacement) {
  const { command, binding } = input
  const pin =
    command.placement?.kind === "pinned" ? command.placement.place : undefined
  const required = command.require?.accelerator
  const missing = new Set<"absent" | "unknown">()
  const eligible = input.offers.filter(
    (candidate): candidate is JobCandidate => {
      if (!candidate) return false
      const { target, place, offered } = candidate
      if (
        (pin &&
          (pin.computerId !== target.computerId ||
            pin.placeId !== target.placeId)) ||
        offered.availableSlots < 1 ||
        offered.resources.cpuMillis < (command.resources?.cpuMillis ?? 0) ||
        offered.resources.memoryBytes < (command.resources?.memoryBytes ?? 0) ||
        BigInt(offered.resources.storageBytes) < input.pinnedBytes ||
        (required &&
          (!offered.accelerator || place.gpu?.device !== required.device))
      )
        return false
      if (
        offered.executable === "absent" ||
        (offered.executable === "unknown" && !pin)
      ) {
        missing.add(offered.executable)
        return false
      }
      return true
    },
  )
  const selected = firstOffer(
    eligible,
    ({ target, place, offered }, index) => ({
      criteria: [
        input.ordered ? index : 0,
        command.prefer?.accelerator === "gpu" &&
        offered.accelerator &&
        place.gpu
          ? 0
          : 1,
        -(input.localBytes.get(target.computerId) ?? 0n),
        target.computerId === binding.taskSeat.holderComputer.computerId
          ? 0
          : 1,
      ],
      id: sharedCanonicalJson(target),
      generation: 0,
    }),
  )
  return { selected, missing }
}

export function shortlistCapabilityPlacement(
  offer: ExecutionSurfaceOffer,
  need: ShortlistNeed,
) {
  return offerRefusals(offer, { ...need, stage: "shortlist" }).pipe(
    Effect.map((missing) => missing.length === 0),
  )
}

type SurfacePlacement = Omit<SelectionNeed, "costs" | "placeRequirements"> & {
  readonly offers: ReadonlyArray<ExecutionSurfaceOffer>
  readonly policy: ExecutionSurfacePlacementPolicy
  readonly preferredOfferGroups?: ReadonlyArray<ReadonlyArray<string>>
  readonly pinnedPlaceDeclared?: boolean
}

export function planCapabilityPlacement(
  input: JobPlacement,
): ReturnType<typeof chooseJob>
export function planCapabilityPlacement(
  input: SurfacePlacement,
): ReturnType<typeof chooseSurface>
export function planCapabilityPlacement(
  input: SurfacePlacement | JobPlacement,
) {
  return "stage" in input ? chooseJob(input) : chooseSurface(input)
}

function chooseSurface(input: SurfacePlacement) {
  return Effect.gen(function* () {
    const consideredOfferIds = ordered(
      input.offers.map(({ offerId }) => offerId),
    )
    const { bindingContentAddress: _bindingContentAddress, ...bindingBody } =
      input.binding
    const { policyFingerprint: _policyFingerprint, ...policyBody } =
      input.policy
    const bindingContentAddress =
      yield* executionSurfacePlacementContentAddress(
        placementBindingNamespace(input.binding),
        bindingBody,
      )
    const policyFingerprint = yield* executionSurfacePlacementContentAddress(
      EXECUTION_SURFACE_PLACEMENT_POLICY_SCHEMA_VERSION,
      policyBody,
    )
    const bindingMismatch =
      input.binding.bindingContentAddress !== bindingContentAddress ||
      input.policy.policyFingerprint !== policyFingerprint ||
      !placementMatchesSeat(input)
    const evaluated = yield* Effect.forEach(input.offers, (offer) =>
      offerRefusals(offer, {
        ...input,
        stage: "select",
        costs: input.policy,
        placeRequirements: input.policy.placeRequirements,
      }).pipe(Effect.map((failures) => ({ offer, failures }))),
    )
    const failures = evaluated
      .flatMap(({ failures }) => failures)
      .sort((left, right) =>
        compareCanonicalText(
          `${left.offerId}\0${left.code}\0${left.required}\0${left.observed}`,
          `${right.offerId}\0${right.code}\0${right.required}\0${right.observed}`,
        ),
      )
    const pinnedEnvironment = input.place
    const pinnedPlaceId = pinnedEnvironment.placeId
    const computerAbsent =
      pinnedEnvironment.host !== undefined || input.pinnedPlaceDeclared === true
    if (
      !input.offers.some(
        (offer) =>
          offer.profile.place.placeId === pinnedPlaceId &&
          (pinnedEnvironment.host === undefined ||
            offer.targetComputer.computerId ===
              pinnedEnvironment.host.computerId),
      )
    )
      failures.push(
        computerAbsent
          ? missing(
              `place:${pinnedPlaceId}`,
              "owner_presence_missing",
              "present",
              "absent",
            )
          : missing(
              `place:${pinnedPlaceId}`,
              "place_not_offered",
              "offered",
              "absent",
            ),
      )
    if (bindingMismatch) {
      failures.unshift(
        missing(
          `binding:${input.binding.bindingId}`,
          "binding_mismatch",
          input.placement.spaceId,
          input.binding.bindingContentAddress,
        ),
      )
    }
    const eligible = bindingMismatch
      ? []
      : evaluated
          .filter(({ failures: offerFailures }) => offerFailures.length === 0)
          .map(({ offer }) => offer)
    const groups = input.preferredOfferGroups ?? []
    const selected = firstOffer(eligible, (offer) => {
      const group = groups.findIndex((ids) => ids.includes(offer.offerId))
      return {
        criteria: [
          group < 0 ? groups.length : group,
          ...input.policy.ranking.map((criterion) =>
            rankingValue(criterion, offer, input.binding),
          ),
        ],
        id: offer.offerId,
        generation: offer.generation,
      }
    })
    const shared = {
      schemaVersion: EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION,
      bindingContentAddress: input.binding.bindingContentAddress,
      policyFingerprint: input.policy.policyFingerprint,
      consideredOfferIds,
      decidedAt: input.decidedAt,
    }
    if (!selected) {
      const body = {
        ...shared,
        kind: "missing_predicates" as const,
        missingPredicates:
          failures.length > 0
            ? failures
            : [
                missing(
                  "offer:none",
                  "place_not_offered",
                  "surface_offer",
                  "absent",
                ),
              ],
      }
      const contentAddress = yield* executionSurfacePlacementContentAddress(
        "outer.execution-surface-missing-predicates.v1",
        body,
      )
      return yield* Effect.try(() =>
        decodeExecutionSurfacePlacementResult({
          ...body,
          contentAddress,
        }),
      )
    }
    const body = {
      ...shared,
      kind: "selected_offer" as const,
      proposalId: `surface-proposal:${input.binding.bindingId}`,
      selectedOffer: {
        offerId: selected.offerId,
        generation: selected.generation,
        payloadSha256: selected.payloadSha256,
        targetComputer: selected.targetComputer,
        providerId: selected.profile.providerId,
        providerFingerprint: selected.profile.providerFingerprint,
        declaredProviderFingerprint:
          selected.profile.declaredProviderFingerprint,
        profileId: selected.profile.profileId,
        profileFingerprint: selected.profile.profileFingerprint,
      },
      refusals: failures,
    }
    const contentAddress = yield* executionSurfacePlacementContentAddress(
      EXECUTION_SURFACE_SELECTED_OFFER_SCHEMA_VERSION,
      body,
    )
    return yield* Effect.try(() =>
      decodeExecutionSurfacePlacementResult({
        ...body,
        contentAddress,
      }),
    )
  })
}

type PlacementRoute = {
  readonly rttMs: number | null
  readonly goodputBps: number | null
  readonly queuedBytes: number
}
type PlacementSample = {
  executionMs: number
  requestBytes: number
  responseBytes: number
  observedAt: number
}
type Executor = {
  readonly personId: string
  readonly spaceId: string
  readonly computerId: string
  readonly placeId: string
}

export function makePlacementEstimates() {
  const measurements = new Map<string, PlacementSample>()
  const key = (target: Executor) =>
    JSON.stringify([
      target.personId,
      target.spaceId,
      target.computerId,
      target.placeId,
    ])
  const current = (target: Executor, now: number) => {
    const value = measurements.get(key(target))
    return value &&
      now - value.observedAt < 15 * 60 * 1000 &&
      now >= value.observedAt
      ? value
      : undefined
  }
  const networkMs = (bytes: number, route: PlacementRoute | undefined) =>
    route?.goodputBps && route.goodputBps > 0
      ? (bytes * 1000) / route.goodputBps
      : bytes / 1024
  const observe = (
    target: Executor,
    sample: PlacementSample,
    route: PlacementRoute | undefined,
  ) => {
    const old = current(target, sample.observedAt)
    const duration = Math.max(
      1,
      sample.executionMs -
        (route
          ? (route.rttMs ?? 0) +
            networkMs(sample.requestBytes + sample.responseBytes, route)
          : 0),
    )
    const id = key(target)
    measurements.delete(id)
    const first = measurements.keys().next()
    if (measurements.size >= 1024 && !first.done)
      measurements.delete(first.value)
    const blend = (prev: number, next: number) => 0.75 * prev + 0.25 * next
    measurements.set(
      id,
      old
        ? {
            executionMs: blend(old.executionMs, duration),
            requestBytes: blend(old.requestBytes, sample.requestBytes),
            responseBytes: blend(old.responseBytes, sample.responseBytes),
            observedAt: sample.observedAt,
          }
        : { ...sample, executionMs: duration },
    )
  }
  const estimate = (
    target: Executor,
    now: number,
    local: boolean,
    inFlight: number,
    route: PlacementRoute | undefined,
  ) => {
    const prior = current(target, now)
    const run = prior?.executionMs ?? 1000
    const queue = inFlight * run
    const transfer = local
      ? 0
      : (route?.rttMs ?? 150) +
        networkMs(
          (route?.queuedBytes ?? 0) +
            (prior?.requestBytes ?? 4096) +
            (prior?.responseBytes ?? 16384),
          route,
        )
    return {
      expectedMs: queue + run + transfer,
      measured: prior !== undefined || route !== undefined,
    }
  }
  return { observe, estimate }
}
