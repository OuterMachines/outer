import {
  Cause,
  Context,
  Effect,
  Exit,
  Option,
  Schema,
  type Scope,
} from "effect"
import type { GatewayUnknownValue } from "@outer/gate"
import { computerIsOutOfFiles, diskIsFull } from "#outer/database/disk-full"

export class FleetRequiredDriverError extends Schema.TaggedError<FleetRequiredDriverError>()(
  "FleetRequiredDriverError",
  {
    code: Schema.Literals([
      "required_driver_missing",
      "required_driver_stopped",
    ]),
    driver: Schema.String,
  },
) {}

type RequiredDriver = {
  readonly check: Effect.Effect<void, FleetRequiredDriverError>
}
export class CommandDeliveryDriver extends Context.Service<
  CommandDeliveryDriver,
  RequiredDriver & {
    readonly start: <A, E, R>(
      run: Effect.Effect<A, E, R>,
    ) => Effect.Effect<void, never, R | Scope.Scope>
  }
>()("@outer/distro/CommandDeliveryDriver") {}

export const logRequiredDriverStop = <A, E>(
  driver: string,
  exit: Exit.Exit<A, E>,
) =>
  Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)
    ? Effect.void
    : Effect.logError(
        "A required driver stopped; requests are refused with required_driver_stopped until the Gateway restarts.",
        {
          code: "required_driver_stopped",
          driver,
          cause: Cause.pretty(exit.cause),
        },
      )

const passesOnItsOwn = (failure: GatewayUnknownValue) =>
  diskIsFull(failure) || computerIsOutOfFiles(failure)

export const roundGoesOn = <E, A, R>(
  cause: Cause.Cause<E>,
  warned: (failure: GatewayUnknownValue) => Effect.Effect<A, never, R>,
): Effect.Effect<A, never, R> =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.interrupt
    : Cause.hasDies(cause) && !passesOnItsOwn(Cause.squash(cause))
      ? Effect.die(Cause.squash(cause))
      : warned(Cause.squash(cause))

export const checkRequiredFleetDrivers = Effect.gen(function* () {
  const commands = yield* Effect.serviceOption(CommandDeliveryDriver)
  if (Option.isNone(commands))
    return yield* new FleetRequiredDriverError({
      code: "required_driver_missing",
      driver: CommandDeliveryDriver.key,
    })
  yield* commands.value.check
  return yield* Effect.void
})
