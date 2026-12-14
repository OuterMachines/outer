import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import type { TaskPlaceCheck } from "#outer/execution-host/task-place"
import type {
  ExecutionSurfaceReservationReceipt,
  ExecutionSurfaceReservationRefusal,
  ExecutionSurfacePlacementResult,
  ExecutionSurfaceOffer,
} from "@outer/gate/contracts"
import type { WaitedHost } from "#outer/execution-host/host-wait-kinds"
import type { RuntimePackRequirementPlan } from "@outer/gate/contracts/runtime-packs"
import {
  type PlaceCheckRefusal,
  type TaskPlaceChoice,
  TaskPlaceChoiceSchema,
} from "@outer/gate/contracts/place"
import { Context as EffectContext, type Effect, Schema } from "effect"

export const AttemptPlacementSchema = Schema.Struct({
  coLocate: Schema.optionalKey(Schema.Literal(true)),
  spaceId: Schema.NonEmptyString,
  place: Schema.optional(TaskPlaceChoiceSchema),
  packet: Schema.Boolean,
  checkPlace: Schema.optional(Schema.Literal(true)),
})
export type AttemptPlacement = Schema.Schema.Type<typeof AttemptPlacementSchema>

export type AutomaticPlaceRequest = {
  readonly order: "ordered" | "ranked"
  readonly taskId: string
  readonly personId: string
  readonly spaceId: string
  readonly candidates: ReadonlyArray<TaskPlaceCheck>
}

export type ExecutionSurfaceSelectionFailure = {
  readonly message: string
  readonly placeRefusal?: PlaceCheckRefusal
}

export type SkippedPlace = {
  readonly placeId: string
  readonly computerId: string
  readonly computer: string
  readonly refusal: string
  readonly unreachable: boolean
}

export type WaitForHost = {
  readonly kind: "wait"
  readonly hosts: ReadonlyArray<WaitedHost>
  readonly ownOfferLapsed?: true
}

export type WaitForOwner = {
  readonly kind: "wait_for_owner"
  readonly statement: string
}

export type ExecutionSurfaceSelectionResult =
  | ExecutionSurfaceReservationRefusal
  | WaitForHost
  | WaitForOwner
  | (ExecutionSurfaceReservationReceipt & {
      readonly selectedOffer: ExecutionSurfaceOffer
      readonly passedOver: ReadonlyArray<{
        readonly placeId: string
        readonly reason: string
      }>
    })

export type ExecutionSurfaceSelectionServiceApi = {
  readonly shortlistAgentChild: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly places: ReadonlyArray<{
      readonly placeId: string
      readonly computerId: string
    }>
    readonly preferred?: string
  }) => Effect.Effect<
    {
      readonly placeId: string
      readonly tier: number
      readonly pressure: number
      readonly onDisk: boolean
    } | null,
    ExecutionSurfaceSelectionFailure
  >
  readonly currentSeat?: (input: {
    readonly taskId: string
    readonly spaceId: string
  }) => Effect.Effect<
    ExecutionSurfaceReservationReceipt["taskSeat"],
    ExecutionSurfaceSelectionFailure
  >
  readonly prepareTask?: (input: {
    readonly placement: AttemptPlacement
    readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
    readonly taskRef: { readonly rootId: string; readonly taskId: string }
    readonly requestedAt: string
  }) => Effect.Effect<
    {
      readonly place: TaskPlaceChoice
      readonly offer: ExecutionSurfaceOffer
    } | null,
    ExecutionSurfaceSelectionFailure
  >
  readonly probe?: (input: {
    readonly placement: AttemptPlacement
    readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
    readonly operationRef: ExecutionSurfaceReservationReceipt["operationRef"]
    readonly requestedAt: string
  }) => Effect.Effect<
    ExecutionSurfacePlacementResult,
    ExecutionSurfaceSelectionFailure
  >
  readonly release?: (
    reservation: Pick<
      ExecutionSurfaceReservationReceipt,
      "reservationId" | "requestContentAddress"
    >,
  ) => Effect.Effect<void, ExecutionSurfaceSelectionFailure>
  readonly reserve: (input: {
    readonly job?: DeclaredJobRequest
    readonly placement: AttemptPlacement
    readonly runtimePackRequirementPlan?: RuntimePackRequirementPlan
    readonly operationRef: ExecutionSurfaceReservationReceipt["operationRef"]
    readonly requestedAt: string
    readonly skipped?: ReadonlyArray<SkippedPlace>
  }) => Effect.Effect<
    ExecutionSurfaceSelectionResult,
    ExecutionSurfaceSelectionFailure
  >
}

export class ExecutionSurfaceSelectionService extends EffectContext.Service<
  ExecutionSurfaceSelectionService,
  ExecutionSurfaceSelectionServiceApi
>()("@outer/distro/ExecutionSurfaceSelectionService") {}
