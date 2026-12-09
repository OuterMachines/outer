import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { type Duration, Effect, Layer, Option } from "effect"
import { makeAttemptPhases } from "#outer/execution-core/attempt-phases"
import {
  ExecutionCoreComputer,
  type WaitingAttempt,
  type WaitingReason,
} from "#outer/execution-core/ports"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export function executionCoreComputerLayer(interruptBound: Duration.Input) {
  return Layer.effect(
    ExecutionCoreComputer,
    Effect.gen(function* () {
      const computer = yield* (yield* LocalComputerIdentity).current()
      const bus = yield* Effect.serviceOption(GatewayEventBus)
      const availability = yield* ComputerAvailability
      return ExecutionCoreComputer.of({
        computerId: computer.computerId,
        background: yield* Effect.scope,
        interruptBound,
        endingTurns: new Map(),
        waiting: new Map<string, WaitingAttempt>(),
        woken: new Map<WaitingReason, number>(),
        resumedByInstance: new Set<string>(),
        refusedElsewhere: new Map(),
        phases: makeAttemptPhases(
          Option.isNone(bus)
            ? undefined
            : (bus.value.publishTransient ?? bus.value.publish),
        ),
        refusedWhileCatchingUp: availability.refusedSoFar,
        caughtUp: availability.untilCaughtUp,
      })
    }),
  )
}
