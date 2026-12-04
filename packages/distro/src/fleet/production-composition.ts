import {
  FLEET_REQUIRED_DRIVERS,
  checkRequiredFleetDrivers,
} from "#outer/fleet/required-driver"
import { Context, Effect, Option, Schema } from "effect"

const FLEET_PRODUCTION_SERVICE_KEYS = [
  ...FLEET_REQUIRED_DRIVERS.map((tag) => tag.key),
  "@outer/gate/AppConnectionService",
  "@outer/gate/UsersAuthService",
  "@outer/distro/ManagedAppCredentialAuthority",
  "@outer/distro/FleetFactAdmissionRegistry",
  "@outer/distro/SurfacePlacementRepository",
  "@outer/distro/SurfacePlacementAuthority",
  "@outer/distro/TurnIntake",
  "@outer/distro/PluginArtifactHost",
  "@outer/distro/PersonalRootService",
  "@outer/distro/FolderHeadSeat",
  "@outer/distro/FleetRosterService",
  "@outer/distro/FleetSessionVerificationService",
  "@outer/distro/FleetLocalSessionRepository",
  "@outer/distro/FleetFactRepository",
  "@outer/distro/FleetBlobPeerClient",
  "@outer/distro/SpaceRulesSeatResolver",
  "@outer/distro/TaskSeatDecisionAuthority",
  "@outer/distro/FleetSeatMutationService",
  "@outer/distro/FleetFrontierContent",
] as const

export class FleetProductionCompositionError extends Schema.TaggedError<FleetProductionCompositionError>()(
  "FleetProductionCompositionError",
  {
    code: Schema.Literal("missing_service"),
    services: Schema.Array(Schema.String),
  },
) {}

const validateFleetProductionComposition = <Services>(input: {
  readonly context: Context.Context<Services>
}) =>
  Effect.gen(function* () {
    const required: ReadonlyArray<string> = FLEET_PRODUCTION_SERVICE_KEYS
    const missing = required.filter((key) =>
      Option.isNone(
        Context.getOption(input.context, Context.Service<unknown>(key)),
      ),
    )
    if (missing.length > 0)
      return yield* new FleetProductionCompositionError({
        code: "missing_service",
        services: missing,
      })
    return yield* Effect.void
  })

export const fleetProductionCompositionGuard = () =>
  Effect.gen(function* () {
    const context = yield* Effect.context()
    yield* validateFleetProductionComposition({ context })
    yield* checkRequiredFleetDrivers
  })
