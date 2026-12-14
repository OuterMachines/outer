import { fitsJobAllocation } from "#outer/execution-host/declared-job-capacity"
import { agentChildCapacity } from "#outer/execution-host/agent-child-capacity"
import {
  type PlaceCheckRefusal,
  placeKey,
  type TaskPlaceChoice,
} from "@outer/gate/contracts/place"
import {
  nothingCanRun,
  type OfferedPlaces,
  type OfferedPlace,
  offeredFor,
  runsAsItsOwner,
} from "@outer/gate/contracts/space-places"
import {
  launchCandidates,
  notFailedToStart,
  launchRefusal,
  ownerWaitOf,
  type LaunchOrder,
  OfflinePlace,
  TaskPlaceAuthority,
  type TaskPlaceAuthorityApi,
  type TaskPlaceCheck,
} from "#outer/execution-host/task-place"

import type {
  ExecutionSurfaceOffer,
  ExecutionSurfaceReservationReceipt,
  ExecutionSurfaceReservationRequest,
  FleetFactScope,
  ExecutionSurfaceMissingPredicate,
} from "@outer/gate/contracts"
import type { ExecutionSurfaceAttemptBinding } from "@outer/gate/contracts/execution-surface-placement"
import { SPACE_NETWORK_POSTURE_DEFAULT } from "@outer/gate/contracts/execution-egress"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  FLEET_FACT_FRONTIER_SCHEMA_VERSION,
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
  type FleetFactFrontier,
} from "@outer/gate/contracts/fleet-fact"
import { leadTaskHolderKey } from "@outer/gate/contracts/lead"
import { Clock, Data, Effect, Layer, Option } from "effect"
import type { ProductDistribution } from "#outer/distribution/product-distribution"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  joinCapabilityPlacementBinding,
  joinTaskPreparationPlacementBinding,
  makeExecutionSurfacePlacementPolicy,
  offersHostingPlace,
  planCapabilityPlacement,
  shortlistCapabilityPlacement,
} from "#outer/execution-host/capability-placement"
import {
  makeExecutionSurfaceReservationRequest,
  SurfacePlacementAuthority,
  type SurfacePlacementAuthorityApi,
} from "#outer/execution-host/surface-placement-authority"
import {
  SurfacePlacementRepository,
  type SurfacePlacementRepositoryApi,
} from "#outer/execution-host/surface-placement-repository"
import {
  ExecutionSurfaceOfferLifecycle,
  type ExecutionSurfaceOfferLifecycleApi,
} from "#outer/execution-host/execution-surface-offer-lifecycle"
import { TaskHolders } from "#outer/lead/task-holders"
import {
  SpaceRepository,
  type SpaceRepositoryApi,
} from "#outer/spaces/space-repository"
import { sha256Hex } from "#outer/crypto/hash"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { directNetworkPlacementPreference } from "#outer/execution-host/space-network-posture"
import { spaceVmSizeAttemptCapacity } from "#outer/execution-host/space-vm-size"
import {
  pluginVmSetupRunsOnGuest,
  runtimePackGuestTargetKey,
  VmSetupGuestInstallSources,
  type VmSetupGuestInstallSourcesApi,
} from "#outer/vm-setup/plugin-sources"
import type { RuntimePackGuestTarget } from "@outer/gate/contracts/runtime-pack-supply-target"
import type { WaitForHost } from "#outer/execution-host/surface-selection-service"
import type { WaitedHost } from "#outer/execution-host/host-wait-kinds"
import { activeAttemptSlots } from "#outer/execution-host/surface-placement-repository"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { suppliedByGuestRuntime } from "#outer/execution-host/attempt-api-client"
import { taskPlaceEntries } from "@outer/gate/contracts/space-places"
import {
  ExecutionSurfaceSelectionService,
  type ExecutionSurfaceSelectionServiceApi,
} from "#outer/task/invocation/scheduler-contracts"
import { EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION } from "@outer/gate/contracts/execution-surface-placement"
import * as Crypto from "@outer/utils/crypto"

const MAX_CURRENT_SURFACE_OFFERS = 256

function waitingState(
  missing: ReadonlyArray<ExecutionSurfaceMissingPredicate>,
): WaitedHost["state"] | null {
  const away = (predicate: ExecutionSurfaceMissingPredicate) =>
    predicate.code === "owner_presence_missing" ||
    predicate.code === "offer_expired"
  const noRoom = (predicate: ExecutionSurfaceMissingPredicate) =>
    predicate.code === "capacity_insufficient" &&
    predicate.required.startsWith("attempts:")
  if (missing.length > 0 && missing.every(away)) return "offline"
  return missing.some(
    ({ offerId }) =>
      missing.some(
        (predicate) => predicate.offerId === offerId && noRoom(predicate),
      ) &&
      missing.every(
        (predicate) =>
          predicate.offerId !== offerId || away(predicate) || noRoom(predicate),
      ),
  )
    ? "full"
    : null
}
function missingPredicatesText(
  missing: ReadonlyArray<ExecutionSurfaceMissingPredicate>,
) {
  return missing
    .map(
      (predicate) =>
        `${predicate.code} (needs ${predicate.required}, has ${predicate.observed})`,
    )
    .join("; ")
}

export class ExecutionSurfaceSelectionError extends Data.TaggedError(
  "ExecutionSurfaceSelectionError",
)<{
  readonly code:
    | "invalid_input"
    | "policy_unavailable"
    | "holder_unavailable"
    | "offer_discovery_failed"
    | "placement_unavailable"
    | "reservation_failed"
  readonly message: string
  readonly cause?: unknown
  readonly placeRefusal?: PlaceCheckRefusal
}> {}

function selectionError(
  code: ExecutionSurfaceSelectionError["code"],
  message: string,
  cause?: unknown,
) {
  return new ExecutionSurfaceSelectionError({ code, message, cause })
}

function exactInstant(value: string) {
  const epoch = Date.parse(value)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === value
    ? epoch
    : null
}

function spaceScope(spaceId: string): FleetFactScope {
  return { kind: "space", space: { kind: "space", spaceId } }
}

const SPACE_LAW_FRONTIER_NAMESPACE = "outer.execution-surface.space-law.v1"

type TaskHolderFrame = ExecutionSurfaceAttemptBinding["taskSeat"]

function exactOffer(
  offers: ReadonlyArray<ExecutionSurfaceOffer>,
  selected: {
    readonly offerId: string
    readonly generation: number
    readonly payloadSha256: string
  },
) {
  return offers.find(
    (offer) =>
      offer.offerId === selected.offerId &&
      offer.generation === selected.generation &&
      offer.payloadSha256 === selected.payloadSha256,
  )
}

type LaunchCandidate = Pick<
  TaskPlaceCheck,
  | "choice"
  | "attachment"
  | "network"
  | "declaration"
  | "refusal"
  | "waitsForSetup"
>

function guestOnly(offers: ReadonlyArray<ExecutionSurfaceOffer>) {
  return (
    offers.length > 0 &&
    offers.every(
      (offer) => offer.profile.runtimePackSupplyBoundary === "place_guest",
    )
  )
}

type GuestUnsuppliedDecision = Effect.Success<
  ReturnType<VmSetupGuestInstallSourcesApi["resolve"]>
>[number]

type GuestShortfall = {
  readonly guestTarget: RuntimePackGuestTarget
  readonly copiesOnly: boolean
  readonly unsupplied: ReadonlyArray<GuestUnsuppliedDecision>
}

type GuestScope = {
  readonly key: string
  readonly guestTarget: RuntimePackGuestTarget
  readonly placePluginId: string | undefined
  readonly copiesOnly: boolean
  readonly offerIds: ReadonlyArray<string>
}

function guestScopesOf(
  offers: ReadonlyArray<ExecutionSurfaceOffer>,
  offered: OfferedPlaces | undefined,
) {
  const scopes = new Map<string, GuestScope>()
  for (const offer of offers) {
    const guestTarget = offer.profile.runtimePackGuestSupply?.guestTarget
    if (
      offer.profile.runtimePackSupplyBoundary !== "place_guest" ||
      guestTarget === undefined
    )
      continue
    const place = offered?.get(
      placeKey(offer.profile.place.placeId, offer.targetComputer.computerId),
    )
    const placePluginId = place?.pluginId
    const copiesOnly = place?.joined !== undefined
    const key = `${runtimePackGuestTargetKey(guestTarget)}\u0000${placePluginId ?? ""}\u0000${copiesOnly ? "copies" : "setup"}`
    scopes.set(key, {
      key,
      guestTarget,
      placePluginId,
      copiesOnly,
      offerIds: [...(scopes.get(key)?.offerIds ?? []), offer.offerId],
    })
  }
  return [...scopes.values()]
}

function guestUnsuppliedPacks(input: {
  readonly spaceId: string
  readonly guestOnlyCandidates: boolean
  readonly offers: ReadonlyArray<ExecutionSurfaceOffer>
  readonly offered: OfferedPlaces | undefined
  readonly requirements: ReadonlyArray<{
    readonly packId: string
    readonly entrypoint: string
  }>
  readonly sources: VmSetupGuestInstallSourcesApi | undefined
}) {
  const sources = input.sources
  return Effect.gen(function* () {
    const byTarget = new Map<string, GuestShortfall>()
    if (
      input.guestOnlyCandidates &&
      sources !== undefined &&
      input.requirements.length > 0
    )
      for (const scope of guestScopesOf(input.offers, input.offered)) {
        const decisions = yield* sources.resolve({
          spaceId: input.spaceId,
          guestTarget: scope.guestTarget,
          placePluginId: scope.placePluginId,
          copiesOnly: scope.copiesOnly,
          requirements: input.requirements,
        })
        byTarget.set(scope.key, {
          guestTarget: scope.guestTarget,
          copiesOnly: scope.copiesOnly,
          unsupplied: decisions.filter((decision) => decision.source === null),
        })
      }
    return (
      offers: ReadonlyArray<ExecutionSurfaceOffer>,
    ): GuestShortfall | null => {
      if (!guestOnly(offers)) return null
      const shortfalls = guestScopesOf(offers, input.offered).flatMap(
        (scope) => {
          const shortfall = byTarget.get(scope.key)
          return shortfall === undefined ? [] : [shortfall]
        },
      )
      if (shortfalls.some((shortfall) => shortfall.unsupplied.length === 0))
        return null
      return shortfalls[0] ?? null
    }
  })
}

const guestPlatformNames = {
  linux: "Linux",
  darwin: "macOS",
} satisfies Record<RuntimePackGuestTarget["platform"], string>

function guestShortfallMessage(shortfall: GuestShortfall) {
  const names = [
    ...new Set(
      shortfall.unsupplied.map(
        (decision) => decision.providedBy ?? decision.packId,
      ),
    ),
  ].join(" and ")
  if (
    shortfall.copiesOnly ||
    !pluginVmSetupRunsOnGuest(shortfall.guestTarget)
  ) {
    const platform = guestPlatformNames[shortfall.guestTarget.platform]
    return `${names} cannot run inside a ${platform} VM: no plugin offers a ${platform} build of what it needs for this VM's processor, so there is nothing to copy into it.`
  }
  const installers = [
    ...new Set(
      shortfall.unsupplied.flatMap((decision) => decision.installableBy),
    ),
  ].join(" or ")
  return installers === ""
    ? `${names} cannot run inside a VM.`
    : `${names} cannot run inside a VM until ${installers} is turned on in this Space to install what it needs there.`
}

function guestOnlyListRefusal(input: {
  readonly order: LaunchOrder
  readonly short: ReadonlyArray<{
    readonly candidate: LaunchCandidate
    readonly shortfall: GuestShortfall
  }>
  readonly shortOffered: (place: OfferedPlace) => boolean
  readonly failedStarts: ReadonlyArray<{
    readonly placeId: string
    readonly computerId: string
  }>
}) {
  return nothingCanRun({
    needs: input.order.needs,
    refusals: [
      ...input.order.entries.flatMap((entry) =>
        entry.refusal === null ? [] : [entry.refusal],
      ),
      ...input.short.map(
        ({ candidate, shortfall }): PlaceCheckRefusal => ({
          reason: "place_cannot_run",
          placeId: candidate.choice.placeId,
          message: guestShortfallMessage(shortfall),
        }),
      ),
    ],
    offered: new Map(
      [...input.order.offered].filter(
        ([, place]) =>
          !input.shortOffered(place) &&
          !input.failedStarts.some(
            (failed) =>
              failed.placeId === place.placeId &&
              failed.computerId === place.host.computerId,
          ),
      ),
    ),
    places: input.order.entries[0]?.space.places ?? null,
    author: input.order.entries[0]?.author ?? null,
    authorIsMember: input.order.authorIsMember,
    isolatedOnly: input.order.isolatedOnly,
    thisComputer: input.order.thisComputer,
    whoMayRun: input.order.whoMayRun,
  })
}

function placedByDefaultForAMember(
  order: LaunchOrder | null,
  localComputerId: string | undefined,
) {
  const first = order?.entries[0]
  if (
    order?.pinned?.source !== "default" ||
    first === undefined ||
    first.author === null
  )
    return false
  const author = first.author
  const computerOwners = [...order.offered.values()].flatMap((place) =>
    runsAsItsOwner(place) &&
    place.owner !== null &&
    place.host.computerId === localComputerId
      ? [place.owner]
      : [],
  )
  return computerOwners.length > 0
    ? !computerOwners.some((owner) => ownerPrincipalRefsEqual(owner, author))
    : !ownerPrincipalRefsEqual(author, first.space.owner)
}

function notOfferedHere(placeIds: ReadonlyArray<string>) {
  const [only] = placeIds
  const message = `This computer does not offer ${placeIds.length === 1 ? `the ${only} place` : `any of ${placeIds.join(", ")}`}, and nothing else in this Task's list can run it.`
  return new ExecutionSurfaceSelectionError({
    code: "policy_unavailable",
    message: `place_refused: nothing_can_run: ${message}`,
    placeRefusal: {
      reason: "nothing_can_run",
      placeId: placeIds.length === 1 && only ? only : null,
      message,
    },
  })
}

const EVERY_PLACE_FAILED_TO_START =
  "Every place in this Task's list failed to start it."

function makeExecutionSurfaceSelectionService(input: {
  readonly distribution: ProductDistribution
  readonly holders: Pick<
    TaskHolders["Service"],
    "computer" | "claimAt" | "holdsHere"
  >
  readonly spaces: Pick<SpaceRepositoryApi, "loadSpaceOwner" | "loadCurrentLaw">
  readonly repository: SurfacePlacementRepositoryApi
  readonly placement: SurfacePlacementAuthorityApi
  readonly lifecycle?: Pick<ExecutionSurfaceOfferLifecycleApi, "refresh">
  readonly localComputerId?: string
  readonly places?: Pick<TaskPlaceAuthorityApi, "launchOrder" | "checkTask">
  readonly vmSetupGuestInstallSources?: VmSetupGuestInstallSourcesApi
  readonly away?: (
    computerIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>>
  readonly crypto: Crypto.Crypto
  readonly fleetVerifier: FleetEd25519VerifierRuntime
  readonly database: SqliteGatewayDatabaseService
}): ExecutionSurfaceSelectionServiceApi {
  const retainedReservationRequest = (reservationId: string) =>
    input.repository.getReservationRequest
      ? input.repository
          .getReservationRequest(reservationId)
          .pipe(
            Effect.mapError((cause) =>
              selectionError(
                "reservation_failed",
                "The prior surface reservation could not be read.",
                cause,
              ),
            ),
          )
      : Effect.succeed(null)
  const lawFrontiers = new Map<
    string,
    { readonly lawDigest: string; readonly frontier: FleetFactFrontier }
  >()
  const digestOf = (value: Parameters<typeof canonicalJson>[0]) =>
    sha256Hex([canonicalJson(value)]).pipe(
      Effect.map((digest): `sha256:${string}` => `sha256:${digest}`),
    )
  const spaceLawFrontier = (spaceId: string, at: string) =>
    Effect.gen(function* () {
      const law = yield* input.spaces.loadCurrentLaw(spaceId)
      const lawDigest = yield* digestOf({
        namespace: SPACE_LAW_FRONTIER_NAMESPACE,
        law,
      })
      const known = lawFrontiers.get(spaceId)
      if (known !== undefined && known.lawDigest === lawDigest)
        return known.frontier
      const partOf = (part: string) =>
        digestOf({
          namespace: SPACE_LAW_FRONTIER_NAMESPACE,
          part,
          spaceId,
          lawDigest,
        })
      const frontier: FleetFactFrontier = {
        schemaVersion: FLEET_FACT_FRONTIER_SCHEMA_VERSION,
        frontierId: yield* partOf("frontier"),
        scope: spaceScope(spaceId),
        sourceComputer: { computerId: yield* input.holders.computer },
        streams: [],
        gaps: [],
        admittedSetDigest: yield* partOf("admitted"),
        lawFrontierDigest: lawDigest,
        entitlementFrontierDigest: yield* partOf("entitlement"),
        observedAt: at,
      }
      lawFrontiers.set(spaceId, { lawDigest, frontier })
      return frontier
    })
  const taskHolderFrame = (read: {
    readonly coLocate?: boolean
    readonly taskId: string
    readonly spaceId: string
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const owner = yield* input.spaces.loadSpaceOwner(read.spaceId)
      const here = yield* input.holders.computer
      const claim = yield* input.holders.claimAt({
        owner,
        taskId: read.taskId,
      })
      if (
        read.coLocate &&
        (claim.computer !== here || !input.holders.holdsHere(read.taskId))
      )
        return yield* Effect.fail(
          selectionError(
            "holder_unavailable",
            "The child must have a confirmed Task seat on the selected computer before it starts.",
          ),
        )
      return {
        seatId: leadTaskHolderKey(read.taskId),
        object: {
          family: "task",
          objectId: read.taskId,
          scope: spaceScope(read.spaceId),
        },
        holderComputer: { computerId: claim.computer ?? here },
        epoch: claim.revision + 1,
        lawFrontier: yield* spaceLawFrontier(read.spaceId, read.at),
      } satisfies TaskHolderFrame
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof ExecutionSurfaceSelectionError
          ? cause
          : selectionError(
              "holder_unavailable",
              "This computer could not read who holds the Task for execution-surface selection.",
              cause,
            ),
      ),
    )
  const plan = (
    selection:
      | Parameters<ExecutionSurfaceSelectionServiceApi["reserve"]>[0]
      | Parameters<
          NonNullable<ExecutionSurfaceSelectionServiceApi["prepareTask"]>
        >[0],
    retainedRequest?: ExecutionSurfaceReservationRequest | null,
    reserving = false,
  ) =>
    Effect.gen(function* () {
      const { runtimePackRequirementPlan, placement, requestedAt } = selection
      const preparation = "taskRef" in selection
      const operationRef = preparation
        ? selection.taskRef
        : selection.operationRef
      const skipped = "skipped" in selection ? (selection.skipped ?? []) : []
      const requestedAtEpoch = exactInstant(requestedAt)
      if (
        requestedAtEpoch === null ||
        operationRef.taskId.length === 0 ||
        (!preparation &&
          (selection.operationRef.attemptId.length === 0 ||
            selection.operationRef.operationHash.length === 0))
      ) {
        return yield* Effect.fail(
          selectionError(
            "invalid_input",
            "Execution-surface selection requires exact Task authority and a canonical instant.",
          ),
        )
      }
      const policyTemplate =
        input.distribution.executionHostPolicy.rules.surfacePlacement
      if (!policyTemplate) {
        return yield* Effect.fail(
          selectionError(
            "policy_unavailable",
            "The Product has no execution-surface placement policy.",
          ),
        )
      }
      const currentHolder = yield* taskHolderFrame({
        coLocate: placement.coLocate === true,
        taskId: operationRef.taskId,
        spaceId: placement.spaceId,
        at: requestedAt,
      })
      const job = "job" in selection ? selection.job : undefined
      const holderFrame = job?.attempt.taskSeat ?? currentHolder
      if (
        job &&
        (job.executor.computerId !== input.localComputerId ||
          job.executor.computerId !== placement.place?.host?.computerId ||
          job.executor.placeId !== placement.place?.placeId ||
          placement.checkPlace !== true ||
          currentHolder.epoch <= 1 ||
          currentHolder.epoch !== holderFrame.epoch ||
          currentHolder.seatId !== holderFrame.seatId ||
          currentHolder.holderComputer.computerId !==
            holderFrame.holderComputer.computerId ||
          currentHolder.lawFrontier.lawFrontierDigest !==
            holderFrame.lawFrontier.lawFrontierDigest ||
          canonicalJson(currentHolder.object) !==
            canonicalJson(holderFrame.object) ||
          canonicalJson(job.attempt.operationRef) !==
            canonicalJson(operationRef) ||
          canonicalJson(job.attempt.runtimePackRequirementPlan ?? null) !==
            canonicalJson(runtimePackRequirementPlan ?? null))
      )
        return yield* Effect.fail(
          selectionError(
            "holder_unavailable",
            "The worker could not verify the job's original seat, policy and Place.",
          ),
        )
      const hostRules = input.distribution.executionHostPolicy.rules
      const grant = yield* OfflinePlace
      const offlineCheck =
        grant?.fresh &&
        preparation &&
        placement.checkPlace &&
        placement.spaceId === grant.spaceId &&
        operationRef.taskId === grant.taskId &&
        placement.place?.placeId === grant.placeId
          ? grant.check
          : undefined
      const launchOrder =
        offlineCheck !== undefined || input.places === undefined
          ? null
          : yield* input.places
              .launchOrder(operationRef.taskId)
              .pipe(
                Effect.mapError((cause) =>
                  selectionError(
                    "policy_unavailable",
                    "The Task's places could not be checked for execution-surface selection.",
                    cause,
                  ),
                ),
              )
      const attemptPlace = placement.place
      const placeCheck =
        offlineCheck !== undefined
          ? offlineCheck
          : placement.checkPlace === true &&
              attemptPlace !== undefined &&
              input.places !== undefined
            ? yield* input.places
                .checkTask(operationRef.taskId, attemptPlace)
                .pipe(
                  Effect.mapError((cause) =>
                    selectionError(
                      "policy_unavailable",
                      "The place this Task's call names could not be checked.",
                      cause,
                    ),
                  ),
                )
            : null
      const order =
        launchOrder === null || placeCheck === null
          ? launchOrder
          : {
              ...launchOrder,
              pinned: attemptPlace ?? null,
              entries: [placeCheck],
            }
      const askedHere =
        order !== null &&
        attemptPlace !== undefined &&
        (order.pinned === null ||
          canonicalJson(attemptPlace) !== canonicalJson(order.pinned))
          ? taskPlaceEntries(attemptPlace)
          : null
      const listed =
        order === null || askedHere === null
          ? (order?.entries ?? [])
          : order.entries.filter((entry) =>
              askedHere.some(
                (asked) =>
                  asked.placeId === entry.choice.placeId &&
                  (asked.host === undefined ||
                    entry.choice.host === undefined ||
                    asked.host.computerId === entry.choice.host.computerId),
              ),
            )
      if (
        order !== null &&
        attemptPlace !== undefined &&
        askedHere !== null &&
        listed.length === 0
      )
        return yield* Effect.fail(
          new ExecutionSurfaceSelectionError({
            code: "policy_unavailable",
            message: `place_refused: place_not_attached: The ${attemptPlace.placeId} place this Attempt was asked to run in is not in its Task's list.`,
            placeRefusal: {
              reason: "place_not_attached",
              placeId: attemptPlace.placeId,
              message: `The ${attemptPlace.placeId} place this Attempt was asked to run in is not in its Task's list.`,
            },
          }),
        )
      const candidates: ReadonlyArray<LaunchCandidate> = offlineCheck
        ? [offlineCheck]
        : order === null || order.entries.length === 0
          ? attemptPlace === undefined
            ? []
            : [
                {
                  choice: attemptPlace,
                  attachment: null,
                  network: SPACE_NETWORK_POSTURE_DEFAULT,
                  declaration: null,
                  refusal: null,
                  waitsForSetup: false,
                },
              ]
          : listed
      const failedStarts = skipped.flatMap((skip) =>
        skip.unreachable
          ? []
          : [{ placeId: skip.placeId, computerId: skip.computerId }],
      )
      const recoverable = candidates
      const usable = recoverable.filter(
        (candidate) => candidate.refusal === null,
      )
      const ownerWait =
        usable.length === 0 && order !== null ? ownerWaitOf(order) : undefined
      if (ownerWait !== undefined)
        return {
          kind: "wait_for_owner" as const,
          statement: `Waiting for a place that runs your work: ${ownerWait.message}`,
        }
      if (usable.length === 0) {
        const refusal = (order === null ? null : launchRefusal(order)) ??
          recoverable.find((candidate) => candidate.refusal !== null)
            ?.refusal ?? {
            reason: "nothing_can_run" as const,
            placeId: null,
            message: "This Task has no place it can run in.",
          }
        return yield* Effect.fail(
          new ExecutionSurfaceSelectionError({
            code: "policy_unavailable",
            message: `place_refused: ${refusal.reason}: ${refusal.message}`,
            placeRefusal: refusal,
          }),
        )
      }
      const refreshed =
        !retainedRequest && input.lifecycle
          ? yield* input.lifecycle
              .refresh({
                lawFrontierDigest: holderFrame.lawFrontier.lawFrontierDigest,
                observedAt: requestedAt,
              })
              .pipe(
                Effect.mapError((cause) =>
                  selectionError(
                    "offer_discovery_failed",
                    "The local execution-surface offer could not be refreshed from current observations.",
                    cause,
                  ),
                ),
              )
          : []
      const plannedAt = new Date(
        Math.max(Date.parse(requestedAt), yield* Clock.currentTimeMillis),
      ).toISOString()
      const offers = retainedRequest
        ? [retainedRequest.offer]
        : yield* input.repository
            .listCurrentOffers({
              lawFrontierDigest: holderFrame.lawFrontier.lawFrontierDigest,
              observedAt: plannedAt,
              limit: MAX_CURRENT_SURFACE_OFFERS,
            })
            .pipe(
              Effect.mapError((cause) =>
                selectionError(
                  "offer_discovery_failed",
                  "Current execution-surface offers could not be discovered.",
                  cause,
                ),
              ),
            )
      const offersFor = (choice: TaskPlaceChoice) =>
        offersHostingPlace(offers, {
          place: choice,
          localComputerId: input.localComputerId,
          placement,
        })
      const placementPolicy = yield* makeExecutionSurfacePlacementPolicy({
        allowedCostClasses: policyTemplate.allowedCostClasses,
        maximumPriceMicrosPerHour: policyTemplate.maximumPriceMicrosPerHour,
        ranking: policyTemplate.ranking,
        placeRequirements:
          hostRules.placeRequirements === undefined
            ? []
            : [hostRules.placeRequirements],
      }).pipe(
        Effect.mapError((cause) =>
          selectionError(
            "policy_unavailable",
            "The Product execution-surface placement policy is invalid.",
            cause,
          ),
        ),
      )
      const binding = yield* Effect.gen(function* () {
        if (job) return job.attempt
        if (preparation)
          return yield* joinTaskPreparationPlacementBinding({
            runtimePackRequirementPlan,
            taskRef: selection.taskRef,
            taskSeat: holderFrame,
          })
        return yield* joinCapabilityPlacementBinding({
          runtimePackRequirementPlan,
          bindingId: `execution-surface-binding:${selection.operationRef.attemptId}`,
          operation: {
            operationId: selection.operationRef.operationId,
            operationHash: selection.operationRef.operationHash,
            address: {
              rootId: operationRef.rootId,
              taskId: operationRef.taskId,
              attemptId: selection.operationRef.attemptId,
            },
          },
          taskSeat: holderFrame,
        })
      }).pipe(
        Effect.mapError((cause) =>
          selectionError(
            "invalid_input",
            "The placement could not be bound to the Task's holder.",
            cause,
          ),
        ),
      )
      const planFor = (candidate: LaunchCandidate) =>
        Effect.gen(function* () {
          const compatibleOffers = offersFor(candidate.choice)
          const spaceNetworkPosture = candidate.network
          const spaceVmSize = candidate.attachment?.vmSize ?? null
          const pinnedPlaceDeclared =
            (candidate.declaration ??
              (order === null
                ? null
                : (offeredFor(order.offered, candidate.choice) ?? null))) !==
            null
          const vmSetupRequirements = compatibleOffers.some(
            (offer) =>
              offer.profile.runtimePackSupplyBoundary === "place_guest",
          )
            ? (runtimePackRequirementPlan?.requirements ?? []).filter(
                (requirement) => !suppliedByGuestRuntime(requirement),
              )
            : []
          const guestSources = input.vmSetupGuestInstallSources
          const vmSetupGuestInstallSources =
            vmSetupRequirements.length === 0 || guestSources === undefined
              ? []
              : (yield* Effect.forEach(
                  guestScopesOf(compatibleOffers, order?.offered),
                  (scope) =>
                    guestSources
                      .resolve({
                        spaceId: placement.spaceId,
                        guestTarget: scope.guestTarget,
                        placePluginId: scope.placePluginId,
                        copiesOnly: scope.copiesOnly,
                        requirements: vmSetupRequirements,
                      })
                      .pipe(
                        Effect.map((decisions) =>
                          decisions.map((decision) => ({
                            ...decision,
                            offerIds: scope.offerIds,
                          })),
                        ),
                      ),
                )).flat()
          const rooms = new Map<string, number | null>()
          for (const offer of compatibleOffers) {
            const attempts = offer.capacity.attempts
            if (attempts === null) {
              rooms.set(offer.offerId, null)
              continue
            }
            const host = {
              computerId: offer.targetComputer.computerId,
              placeId: offer.profile.place.placeId,
            }
            const used = yield* activeAttemptSlots({
              database: input.database,
              host,
              at: plannedAt,
              ...(preparation ? { besidesTaskId: operationRef.taskId } : {}),
            }).pipe(
              Effect.mapError((cause) =>
                selectionError(
                  "offer_discovery_failed",
                  "The room left on a host could not be read.",
                  cause,
                ),
              ),
            )
            rooms.set(offer.offerId, attempts - used)
          }
          const proposal = yield* planCapabilityPlacement({
            placement,
            binding,
            room: (offer) => rooms.get(offer.offerId) ?? null,
            offers: compatibleOffers,
            vmSetupGuestInstallSources,
            localComputerId: input.localComputerId,
            directNetworkPosture: spaceNetworkPosture === "direct",
            policy: placementPolicy,
            decidedAt: plannedAt,
            vmSize: spaceVmSize,
            pinnedPlaceDeclared,
            place: candidate.choice,
            preferredOfferGroups: [
              ...directNetworkPlacementPreference({
                networkPosture: spaceNetworkPosture,
                offers: compatibleOffers,
              }),
            ],
          }).pipe(
            Effect.mapError((cause) =>
              selectionError(
                "placement_unavailable",
                "Execution-surface ranking could not produce a valid result.",
                cause,
              ),
            ),
          )
          return {
            proposal,
            compatibleOffers,
            spaceVmSize,
            place: candidate.choice,
          }
        })
      const untried = notFailedToStart(usable, failedStarts)
      if (untried.length === 0) {
        const failedMessage = EVERY_PLACE_FAILED_TO_START
        return yield* Effect.fail(
          new ExecutionSurfaceSelectionError({
            code: "policy_unavailable",
            message: `place_refused: nothing_can_run: ${failedMessage}`,
            placeRefusal: {
              reason: "nothing_can_run",
              placeId: null,
              message: failedMessage,
            },
          }),
        )
      }
      const shortfallOf = yield* guestUnsuppliedPacks({
        spaceId: placement.spaceId,
        guestOnlyCandidates:
          order !== null &&
          untried.some((candidate) => guestOnly(offersFor(candidate.choice))),
        offers,
        offered: order?.offered,
        requirements: (runtimePackRequirementPlan?.requirements ?? []).filter(
          (requirement) => !suppliedByGuestRuntime(requirement),
        ),
        sources: input.vmSetupGuestInstallSources,
      })
      const short =
        order === null
          ? []
          : untried.flatMap((candidate) => {
              const shortfall = shortfallOf(offersFor(candidate.choice))
              return shortfall === null ? [] : [{ candidate, shortfall }]
            })
      const runnable = untried.filter(
        (candidate) => !short.some((entry) => entry.candidate === candidate),
      )
      if (order !== null && runnable.length === 0) {
        const refusal = guestOnlyListRefusal({
          order,
          short,
          failedStarts,
          shortOffered: (place) =>
            shortfallOf(
              offersHostingPlace(offers, {
                place: {
                  placeId: place.placeId,
                  host: { computerId: place.host.computerId },
                  source: "chosen",
                },
                placement,
              }),
            ) !== null,
        })
        return yield* Effect.fail(
          new ExecutionSurfaceSelectionError({
            code: "policy_unavailable",
            message: `place_refused: ${refusal.reason}: ${refusal.message}`,
            placeRefusal: refusal,
          }),
        )
      }
      const elsewhere = (candidate: LaunchCandidate) => {
        const host = candidate.choice.host?.computerId
        return (
          input.localComputerId !== undefined &&
          host !== undefined &&
          host !== input.localComputerId
        )
      }
      const awake = launchCandidates(runnable).filter(
        (candidate) => !reserving || !elsewhere(candidate),
      )
      const hostOf = (candidate: LaunchCandidate) =>
        candidate.choice.host?.computerId ?? input.localComputerId ?? ""
      const waited: Array<WaitedHost> = runnable
        .filter((candidate) => !awake.includes(candidate))
        .map((candidate) => ({
          computerId: hostOf(candidate),
          placeId: candidate.choice.placeId,
          state: candidate.waitsForSetup ? "setup" : "offline",
        }))
      const awayHosts =
        input.away === undefined || preparation
          ? new Set<string>()
          : yield* input.away([
              ...new Set(
                awake.flatMap((candidate) =>
                  elsewhere(candidate) ? [hostOf(candidate)] : [],
                ),
              ),
            ])
      const memberDefault = placedByDefaultForAMember(
        order,
        input.localComputerId,
      )
      let ownOfferLapsed = false
      const unoffered: Array<string> = []
      const tried: Array<Effect.Success<ReturnType<typeof planFor>>> = []
      for (const candidate of awake) {
        if (elsewhere(candidate) && !preparation) {
          if (awayHosts.has(hostOf(candidate)))
            waited.push({
              computerId: hostOf(candidate),
              placeId: candidate.choice.placeId,
              state: "offline",
            })
          continue
        }
        if (offersFor(candidate.choice).length === 0) {
          if (memberDefault && offers.length > 0) {
            unoffered.push(candidate.choice.placeId)
            continue
          }
          waited.push({
            computerId: hostOf(candidate),
            placeId: candidate.choice.placeId,
            state: "offline",
          })
          if (
            offersHostingPlace(refreshed, {
              place: candidate.choice,
              localComputerId: input.localComputerId,
              placement,
            }).length > 0
          )
            ownOfferLapsed = true
          continue
        }
        const attempt = yield* planFor(candidate)
        tried.push(attempt)
        if (attempt.proposal.kind === "selected_offer") break
        const state = waitingState(attempt.proposal.missingPredicates)
        if (state !== null)
          waited.push({
            computerId: hostOf(candidate),
            placeId: candidate.choice.placeId,
            state,
          })
        if (state === "offline" && hostOf(candidate) === input.localComputerId)
          ownOfferLapsed = true
      }
      const selected = tried.find(
        (attempt) => attempt.proposal.kind === "selected_offer",
      )
      const passedOver =
        selected === undefined
          ? []
          : tried.flatMap((attempt) =>
              attempt.proposal.kind === "selected_offer" ||
              waitingState(attempt.proposal.missingPredicates) !== null
                ? []
                : [
                    {
                      placeId: attempt.place.placeId,
                      reason: `It cannot run this Attempt: ${missingPredicatesText(attempt.proposal.missingPredicates)}.`,
                    },
                  ],
            )
      if (reserving && selected === undefined && waited.length > 0)
        return { kind: "wait" as const, hosts: waited, ownOfferLapsed }
      if (reserving && tried.length === 0 && unoffered.length > 0)
        return yield* Effect.fail(notOfferedHere(unoffered))
      const firstRunnable = runnable.find(
        (candidate) => !reserving || !elsewhere(candidate),
      )
      const fallback =
        selected ??
        tried[0] ??
        (firstRunnable === undefined
          ? undefined
          : yield* planFor(firstRunnable))
      if (fallback === undefined)
        return { kind: "wait" as const, hosts: waited, ownOfferLapsed }
      const { proposal, compatibleOffers, spaceVmSize, place } = fallback
      return {
        kind: "planned" as const,
        proposal,
        place,
        binding,
        compatibleOffers,
        holderFrame,
        requestedAtEpoch: Date.parse(plannedAt),
        plannedAt,
        spaceVmSize,
        passedOver,
      }
    }).pipe(
      Effect.provideService(Crypto.Crypto, input.crypto),
      Effect.provideService(FleetEd25519Verifier, input.fleetVerifier),
    )
  return ExecutionSurfaceSelectionService.of({
    shortlistAgentChild: ({ taskId, spaceId, places, preferred }) =>
      Effect.gen(function* () {
        const here = input.localComputerId
        const hostRules = input.distribution.executionHostPolicy.rules
        const costs = hostRules.surfacePlacement
        if (here === undefined || !input.places || !input.lifecycle || !costs)
          return null
        const order = yield* input.places.launchOrder(taskId, {
          spaceList: true,
        })
        if (!order || order.refusal || order.thisComputer !== here) return null
        const local = order.entries.flatMap((candidate, index) => {
          const { choice, attachment, refusal, waitsForSetup, declaration } =
            candidate
          if (
            refusal ||
            !attachment ||
            !declaration ||
            waitsForSetup ||
            declaration.host.computerId !== here ||
            attachment.computer.computerId !== here ||
            (choice.host && choice.host.computerId !== here) ||
            (preferred !== undefined && preferred !== choice.placeId) ||
            !places.some(
              (entry) =>
                entry.computerId === here && entry.placeId === choice.placeId,
            )
          )
            return []
          return [
            { candidate, tier: order.automatic === "ordered" ? index : 0 },
          ]
        })
        if (local.length === 0) return null
        const observedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        const { lawFrontierDigest } = yield* spaceLawFrontier(
          spaceId,
          observedAt,
        )
        yield* input.lifecycle.refresh({ lawFrontierDigest, observedAt })
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const offers = yield* input.repository.listCurrentOffers({
          lawFrontierDigest,
          observedAt: at,
          limit: MAX_CURRENT_SURFACE_OFFERS,
        })
        const capacity = yield* agentChildCapacity({
          database: input.database,
          taskId,
          computerId: here,
          holdsHere: input.holders.holdsHere,
          at,
        })
        const placement = { spaceId, packet: order.isolatedOnly }
        const eligible: Array<{
          tier: number
          placeId: string
          pressure: number
          onDisk: boolean
        }> = []
        for (const { candidate, tier } of local) {
          const place = candidate.choice
          const vmSize = candidate.attachment?.vmSize ?? null
          for (const offer of offersHostingPlace(offers, {
            place,
            localComputerId: here,
            placement,
          })) {
            const sized = spaceVmSizeAttemptCapacity({
              vmSize,
              confinementClass: offer.profile.confinementClass,
              placeCapabilities: offer.profile.placeCapabilities,
            })
            const room = capacity(offer, sized)
            if (!room) continue
            if (
              yield* shortlistCapabilityPlacement(offer, {
                binding: {},
                place,
                placement,
                vmSize,
                directNetworkPosture: candidate.network === "direct",
                localComputerId: here,
                lawFrontierDigest,
                placeRequirements:
                  hostRules.placeRequirements === undefined
                    ? []
                    : [hostRules.placeRequirements],
                costs,
                decidedAt: at,
                room: () => room.room,
              })
            )
              eligible.push({
                tier,
                placeId: place.placeId,
                pressure: room.pressure,
                onDisk: candidate.declaration?.sharesInstance === true,
              })
          }
        }
        eligible.sort(
          (a, b) =>
            a.tier - b.tier ||
            a.pressure - b.pressure ||
            a.placeId.localeCompare(b.placeId),
        )
        return eligible[0] ?? null
      }).pipe(
        Effect.provideService(Crypto.Crypto, input.crypto),
        Effect.mapError((cause) =>
          selectionError(
            "offer_discovery_failed",
            "Could not verify the child’s local capacity and Place.",
            cause,
          ),
        ),
      ),
    currentSeat: (scope) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          taskHolderFrame({
            ...scope,
            coLocate: true,
            at: new Date(now).toISOString(),
          }),
        ),
        Effect.provideService(Crypto.Crypto, input.crypto),
      ),
    release: (
      reservation: Pick<
        ExecutionSurfaceReservationReceipt,
        "reservationId" | "requestContentAddress"
      >,
    ) =>
      Effect.gen(function* () {
        const request = input.repository.getReservationRequest
          ? yield* input.repository.getReservationRequest(
              reservation.reservationId,
            )
          : null
        if (
          !request ||
          request.requestContentAddress !== reservation.requestContentAddress
        ) {
          return yield* Effect.fail(
            selectionError(
              "reservation_failed",
              "Reservation release requires its exact retained target-owned request.",
            ),
          )
        }
        if (
          input.localComputerId !== undefined &&
          request.offer.targetComputer.computerId !== input.localComputerId
        )
          return yield* Effect.fail(
            selectionError(
              "reservation_failed",
              "Only this computer's own reservations are released here.",
            ),
          )
        yield* input.repository.release({
          reservationId: reservation.reservationId,
          requestContentAddress: reservation.requestContentAddress,
          releasedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        return undefined
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof ExecutionSurfaceSelectionError
            ? cause
            : selectionError(
                "reservation_failed",
                "The selected surface reservation could not be released.",
                cause,
              ),
        ),
      ),
    prepareTask: (request) =>
      plan(request).pipe(
        Effect.map((planned) => {
          if (
            planned.kind !== "planned" ||
            planned.proposal.kind !== "selected_offer"
          )
            return null
          const offer = exactOffer(
            planned.compatibleOffers,
            planned.proposal.selectedOffer,
          )
          return offer === undefined ? null : { place: planned.place, offer }
        }),
      ),
    probe: (request) =>
      plan(request).pipe(
        Effect.flatMap((planned) =>
          planned.kind === "planned"
            ? Effect.succeed(planned.proposal)
            : Effect.fail(
                selectionError(
                  "placement_unavailable",
                  planned.kind === "wait"
                    ? "No place in the Task's list is on this computer right now."
                    : planned.kind === "wait_for_owner"
                      ? planned.statement
                      : "A read-only placement probe never asks another computer.",
                ),
              ),
        ),
      ),
    reserve: (selectionInput) =>
      Effect.gen(function* () {
        const { operationRef } = selectionInput
        const reservationId = selectionInput.job
          ? `declared-job:${operationRef.operationHash}`
          : `execution-surface-reservation:${operationRef.attemptId}`
        const priorRequest = yield* retainedReservationRequest(reservationId)
        const releasePrior = (
          prior: ExecutionSurfaceReservationRequest,
          message: string,
        ) =>
          input.repository
            .release({
              reservationId: prior.reservationId,
              requestContentAddress: prior.requestContentAddress,
              releasedAt: selectionInput.requestedAt,
            })
            .pipe(
              Effect.mapError((cause) =>
                selectionError("reservation_failed", message, cause),
              ),
            )
        const priorExpired =
          priorRequest !== null &&
          priorRequest.offer.expiresAt <= selectionInput.requestedAt
        if (priorExpired)
          yield* releasePrior(
            priorRequest,
            "An expired surface reservation could not be released.",
          )
        const kept = priorExpired ? null : priorRequest
        const keptPlan = yield* plan(selectionInput, kept, true)
        const superseded =
          kept !== null &&
          keptPlan.kind === "planned" &&
          keptPlan.binding.bindingContentAddress !==
            kept.binding.bindingContentAddress
        if (superseded)
          yield* releasePrior(
            kept,
            "A surface reservation made under earlier Task authority could not be released.",
          )
        const retainedRequest = superseded ? null : kept
        const planned = superseded
          ? yield* plan(selectionInput, null, true)
          : keptPlan
        if (planned.kind === "wait")
          return {
            kind: "wait",
            hosts: planned.hosts,
            ...(planned.ownOfferLapsed ? { ownOfferLapsed: true } : {}),
          } satisfies WaitForHost
        if (planned.kind === "wait_for_owner") return planned
        const {
          proposal,
          binding,
          compatibleOffers,
          holderFrame,
          requestedAtEpoch,
          plannedAt,
          spaceVmSize,
          passedOver,
        } = planned
        if (!("attemptId" in binding.operationRef))
          return yield* Effect.fail(
            selectionError(
              "invalid_input",
              "A Task preparation cannot reserve Attempt authority.",
            ),
          )
        const attemptBinding = {
          ...binding,
          schemaVersion: EXECUTION_SURFACE_PLACEMENT_SCHEMA_VERSION,
          operationRef: binding.operationRef,
        }
        if (proposal.kind !== "selected_offer")
          return yield* Effect.fail(
            selectionError(
              "placement_unavailable",
              `No execution surface in the Task's list can run this Attempt: ${missingPredicatesText(proposal.missingPredicates)}.`,
            ),
          )
        const offer = exactOffer(compatibleOffers, proposal.selectedOffer)
        if (!offer) {
          return yield* Effect.fail(
            selectionError(
              "placement_unavailable",
              "The selected offer is not an exact member of the discovered candidate set.",
            ),
          )
        }
        const resourceBaseline =
          !selectionInput.job && input.repository.getTaskSeatResources
            ? yield* input.repository
                .getTaskSeatResources(holderFrame.seatId)
                .pipe(
                  Effect.mapError((cause) =>
                    selectionError(
                      "reservation_failed",
                      "The retained Task resource baseline could not be read.",
                      cause,
                    ),
                  ),
                )
            : null
        if (resourceBaseline && resourceBaseline.taskId !== operationRef.taskId)
          return yield* Effect.fail(
            selectionError(
              "invalid_input",
              "The retained resource baseline belongs to a different Task.",
            ),
          )
        const sized = spaceVmSizeAttemptCapacity({
          vmSize: spaceVmSize,
          confinementClass: offer.profile.confinementClass,
          placeCapabilities: offer.profile.placeCapabilities,
        })
        const resources = selectionInput.job?.job.policy.resources ?? {
          cpuMillis:
            resourceBaseline?.resources.cpuMillis ??
            sized?.cpuMillis ??
            offer.capacity.attemptSize.cpuMillis,
          memoryBytes:
            resourceBaseline?.resources.memoryBytes ??
            sized?.memoryBytes ??
            offer.capacity.attemptSize.memoryBytes,
          storageBytes:
            resourceBaseline?.resources.storageBytes ??
            offer.capacity.attemptSize.storageBytes,
          concurrentAttempts:
            resourceBaseline?.resources.concurrentAttempts ?? sized?.slots ?? 1,
          maximumDurationMs: offer.capacity.maximumAttemptDurationMs,
        }
        if (selectionInput.job && !fitsJobAllocation(offer, sized, resources))
          return yield* Effect.fail(
            selectionError(
              "placement_unavailable",
              "This Place no longer offers the admitted job resources.",
            ),
          )
        const expiresAtEpoch = requestedAtEpoch + resources.maximumDurationMs
        if (
          !Number.isFinite(expiresAtEpoch) ||
          expiresAtEpoch <= requestedAtEpoch
        ) {
          return yield* Effect.fail(
            selectionError(
              "placement_unavailable",
              "The selected offer cannot authorize a live reservation interval.",
            ),
          )
        }
        const request =
          retainedRequest ??
          (yield* makeExecutionSurfaceReservationRequest({
            reservationId,
            idempotencyKey: reservationId,
            binding: attemptBinding,
            proposal,
            offer,
            resources,
            requestedAt: plannedAt,
            expiresAt: new Date(expiresAtEpoch).toISOString(),
          }).pipe(
            Effect.mapError((cause) =>
              selectionError(
                "invalid_input",
                "The exact execution-surface reservation request is invalid.",
                cause,
              ),
            ),
          ))
        if (
          input.localComputerId !== undefined &&
          offer.targetComputer.computerId !== input.localComputerId
        )
          return yield* Effect.fail(
            selectionError(
              "reservation_failed",
              "A place on another computer is asked of that computer, never reserved from here.",
            ),
          )
        if (selectionInput.placement.coLocate) {
          const current = yield* taskHolderFrame({
            taskId: operationRef.taskId,
            spaceId: selectionInput.placement.spaceId,
            at: plannedAt,
            coLocate: true,
          })
          if (
            current.epoch !== holderFrame.epoch ||
            current.holderComputer.computerId !==
              offer.targetComputer.computerId
          )
            return yield* Effect.fail(
              selectionError(
                "holder_unavailable",
                "This child's seat changed during placement.",
              ),
            )
        }
        const reservation = yield* input.placement
          .reserve({
            request,
            targetComputerId: offer.targetComputer.computerId,
            currentTaskSeat: holderFrame,
            now: plannedAt,
          })
          .pipe(
            Effect.mapError((cause) =>
              selectionError(
                "reservation_failed",
                "The selected execution surface refused its exact reservation.",
                cause,
              ),
            ),
          )
        const ownOfferLapsed =
          reservation.kind === "refused" &&
          offer.targetComputer.computerId === input.localComputerId &&
          (reservation.code === "presence_expired" ||
            reservation.code === "offer_expired" ||
            reservation.code === "stale_offer")
        if (
          reservation.kind === "refused" &&
          (reservation.code === "capacity_overcommitted" ||
            reservation.code === "presence_expired" ||
            reservation.code === "offer_expired" ||
            ownOfferLapsed)
        )
          return {
            kind: "wait",
            hosts: [
              {
                computerId: offer.targetComputer.computerId,
                placeId: offer.profile.place.placeId,
                state:
                  reservation.code === "capacity_overcommitted"
                    ? "full"
                    : "offline",
              },
            ],
            ...(ownOfferLapsed ? { ownOfferLapsed: true } : {}),
          } satisfies WaitForHost
        if (
          reservation.kind === "reserved" &&
          reservation.offer.runtimePackSupplyBoundary === "managed_workload" &&
          reservation.runtimePackRequirementPlan?.requirements.length !== 0
        )
          return yield* Effect.fail(
            selectionError(
              "reservation_failed",
              "This surface's runtime packs live in a managed workload, and no plugin can provision one, so it cannot run an Attempt that needs runtime packs.",
            ),
          )
        return reservation.kind === "reserved"
          ? {
              ...reservation,
              selectedOffer: offer,
              passedOver,
            }
          : reservation
      }).pipe(
        Effect.provideService(Crypto.Crypto, input.crypto),
        Effect.provideService(FleetEd25519Verifier, input.fleetVerifier),
      ),
  })
}

export const executionSurfaceSelectionServiceLayer = Layer.effect(
  ExecutionSurfaceSelectionService,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const holders = yield* TaskHolders
    const spaces = yield* SpaceRepository
    const repository = yield* SurfacePlacementRepository
    const placement = yield* SurfacePlacementAuthority
    const lifecycle = yield* ExecutionSurfaceOfferLifecycle
    const places = yield* Effect.serviceOption(TaskPlaceAuthority)
    const vmSetupGuestInstallSources = yield* Effect.serviceOption(
      VmSetupGuestInstallSources,
    )
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const crypto = yield* Crypto.Crypto
    const fleetVerifier = yield* FleetEd25519Verifier
    const database = yield* SqliteGatewayDatabase
    return makeExecutionSurfaceSelectionService({
      database,
      distribution,
      holders,
      spaces,
      repository,
      placement,
      lifecycle,
      localComputerId: yield* holders.computer.pipe(
        Effect.option,
        Effect.map(Option.getOrUndefined),
      ),
      places: Option.getOrUndefined(places),
      vmSetupGuestInstallSources: Option.getOrUndefined(
        vmSetupGuestInstallSources,
      ),
      away: Option.isSome(availability)
        ? (computerIds) =>
            availability.value
              .away(computerIds)
              .pipe(Effect.orElseSucceed(() => new Set<string>()))
        : undefined,
      crypto,
      fleetVerifier,
    })
  }),
)
