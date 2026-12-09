import {
  ExecutionSurfaceRuntimePackAvailabilityListSchema,
  type ExecutionSurfaceOfferRef,
  type ExecutionSurfaceRuntimePackAvailability,
} from "@outer/gate/contracts"
import { RuntimePackPlaceGuestSupplyTargetSchema } from "@outer/gate/contracts/runtime-pack-supply-target"
import type { PlaceProfile } from "@outer/services/place"
import { Data, Effect, Schema } from "effect"
import {
  RuntimePackSurfaceAvailabilityError,
  type RuntimePackSurfaceAvailabilityApi,
} from "#outer/runtime-packs/surface-availability"

type RuntimePackProfile = Pick<
  PlaceProfile,
  | "confinementClass"
  | "runtimePackAvailability"
  | "runtimePackSupplyBoundary"
  | "runtimePackGuestSupply"
>

export class RuntimePackPlaceGuestSupplyError extends Data.TaggedError(
  "RuntimePackPlaceGuestSupplyError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function runtimePackSupplyBoundaryForProfile(
  profile: RuntimePackProfile,
) {
  if (profile.runtimePackSupplyBoundary !== undefined)
    return profile.runtimePackSupplyBoundary
  return profile.confinementClass === "vm_confined" ||
    profile.confinementClass === "container_confined"
    ? ("managed_workload" as const)
    : ("full_computer" as const)
}

export function runtimePackSupplyFieldsForProfile(profile: RuntimePackProfile) {
  const runtimePackSupplyBoundary = runtimePackSupplyBoundaryForProfile(profile)
  const runtimePackGuestSupply = profile.runtimePackGuestSupply
  if (runtimePackGuestSupply === undefined) return { runtimePackSupplyBoundary }
  return { runtimePackSupplyBoundary, runtimePackGuestSupply }
}

export function runtimePackPlaceGuestSupplyTarget(
  offer: Pick<
    ExecutionSurfaceOfferRef,
    | "runtimePackSupplyBoundary"
    | "runtimePackGuestSupply"
    | "targetComputer"
    | "providerId"
    | "providerFingerprint"
    | "profileId"
    | "profileFingerprint"
  >,
) {
  const supply = offer.runtimePackGuestSupply
  if (offer.runtimePackSupplyBoundary !== "place_guest" || !supply)
    return Effect.fail(
      new RuntimePackPlaceGuestSupplyError({
        message:
          "Environment-guest runtime-pack supply requires a reserved offer that declares its guest supply.",
      }),
    )
  return Schema.decodeUnknownEffect(RuntimePackPlaceGuestSupplyTargetSchema, {
    onExcessProperty: "error",
  })({
    kind: "place_guest",
    computer: offer.targetComputer,
    providerId: offer.providerId,
    providerFingerprint: offer.providerFingerprint,
    profileId: offer.profileId,
    profileFingerprint: offer.profileFingerprint,
    guestTarget: supply.guestTarget,
    delivery: supply.delivery,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new RuntimePackPlaceGuestSupplyError({
          message:
            "The reserved offer does not describe a valid place-guest supply target.",
          cause,
        }),
    ),
  )
}

export function observePlaceRuntimePackAvailability(input: {
  readonly profile: RuntimePackProfile
  readonly fullComputer: () => ReturnType<
    RuntimePackSurfaceAvailabilityApi["observe"]
  >
}): Effect.Effect<
  ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>,
  RuntimePackSurfaceAvailabilityError
> {
  const boundary = runtimePackSupplyBoundaryForProfile(input.profile)
  if (boundary === "place_guest") {
    return input.profile.runtimePackGuestSupply
      ? Effect.succeed([])
      : Effect.fail(
          new RuntimePackSurfaceAvailabilityError({
            message:
              "A place-guest profile must declare the guest target its VM setup installs for.",
          }),
        )
  }
  return boundary === "full_computer"
    ? input.fullComputer()
    : Schema.decodeUnknownEffect(
        ExecutionSurfaceRuntimePackAvailabilityListSchema,
        { onExcessProperty: "error" },
      )(input.profile.runtimePackAvailability ?? []).pipe(
        Effect.mapError(
          (cause) =>
            new RuntimePackSurfaceAvailabilityError({
              message:
                "The managed workload profile reported invalid runtime-pack availability.",
              cause,
            }),
        ),
      )
}
