import type { ComputerReadiness } from "@outer/gate/contracts/computer-pairing"
import { Clock, Effect, Option } from "effect"
import { ComputerAway } from "#outer/lead/computer-away"
import {
  restartingComputerMessage,
  startingComputerMessage,
  unreachedComputerMessage,
  updatingComputerMessage,
} from "#outer/computers/computer-wording"

export const computerReadiness = (computer: {
  readonly computerId: string
  readonly name: string
  readonly personId?: string
}) =>
  Effect.gen(function* () {
    const away = yield* Effect.serviceOption(ComputerAway)
    if (Option.isNone(away)) return Option.none<ComputerReadiness>()
    const seen = yield* away.value.judged(
      computer.computerId,
      computer.personId,
    )
    if (seen.ready || seen.since === undefined)
      return Option.none<ComputerReadiness>()
    const now = yield* Clock.currentTimeMillis
    const since = new Date(
      Number.isFinite(seen.since) ? seen.since : now,
    ).toISOString()
    if (seen.heard && seen.state === "updating")
      return Option.some<ComputerReadiness>({
        state: "updating",
        message: updatingComputerMessage(computer.name),
        since,
      })
    if (seen.heard || seen.state !== undefined)
      return Option.some<ComputerReadiness>({
        state: "starting",
        message:
          seen.state === "updating"
            ? restartingComputerMessage(computer.name)
            : startingComputerMessage(computer.name),
        since,
      })
    if (now - seen.since < 5000) return Option.none<ComputerReadiness>()
    return Option.some<ComputerReadiness>({
      state: "unreachable",
      message: unreachedComputerMessage(computer.name),
      since,
    })
  })
