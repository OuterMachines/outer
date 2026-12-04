import type { ComputerReadiness } from "@outer/gate/contracts/computer-pairing"
import { Clock, Effect, Option } from "effect"
import {
  COMPUTER_UNREACHED_SHOWN_AFTER_MILLIS,
  ComputerAvailability,
} from "#outer/fleet/computer-availability"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { updateAskUnderway } from "#outer/fleet/older-computer-updates"
import { PeerDial, type PeerStanding } from "#outer/fleet/peer-dial"
import {
  type PeerProtocolGap,
  peerProtocolGap,
} from "#outer/fleet/peer-protocol"
import {
  restartingComputerMessage,
  startingComputerMessage,
  unreachedComputerMessage,
  updatingComputerMessage,
  updatingOlderComputerMessage,
} from "#outer/computers/computer-wording"

const RESTART_AFTER_NOT_READY_MILLIS = 180_000

const at = (millis: number) => new Date(millis).toISOString()

function computerReadinessOf(input: {
  readonly computerName: string
  readonly standing: PeerStanding | null
  readonly unreachedSince: number | null
  readonly gap: PeerProtocolGap
  readonly askedToUpdateAt: Option.Option<number>
  readonly now: number
}): Option.Option<ComputerReadiness> {
  const name = input.computerName
  if (input.gap === "paired-older" && Option.isSome(input.askedToUpdateAt))
    return Option.some({
      state: "updating",
      message: updatingOlderComputerMessage(name),
      since: at(input.askedToUpdateAt.value),
    })
  const notReady = input.standing?.notReady ?? null
  const unreachableSince = input.standing?.unreachableSince ?? null
  if (unreachableSince !== null) {
    if (
      notReady !== null &&
      input.now - unreachableSince < RESTART_AFTER_NOT_READY_MILLIS
    )
      return Option.some({
        state: "starting",
        message:
          notReady.readiness === "updating"
            ? restartingComputerMessage(name)
            : startingComputerMessage(name),
        since: at(unreachableSince),
      })
    if (input.now - unreachableSince >= COMPUTER_UNREACHED_SHOWN_AFTER_MILLIS)
      return Option.some({
        state: "unreachable",
        message:
          input.standing?.unreachableMessage ?? unreachedComputerMessage(name),
        since: at(unreachableSince),
      })
    return Option.none()
  }
  if (notReady !== null)
    return Option.some({
      state: notReady.readiness,
      message:
        notReady.readiness === "updating"
          ? updatingComputerMessage(name)
          : startingComputerMessage(name),
      since: at(notReady.since),
    })
  if (input.unreachedSince !== null && input.gap === "none")
    return Option.some({
      state: "unreachable",
      message: unreachedComputerMessage(name),
      since: at(input.unreachedSince),
    })
  return Option.none()
}

export const computerReadiness = (computer: {
  readonly computerId: string
  readonly name: string
}) =>
  Effect.gen(function* () {
    const peerDial = yield* PeerDial
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const now = yield* Clock.currentTimeMillis
    return computerReadinessOf({
      computerName: computer.name,
      standing: peerDial.computerStanding(computer.computerId),
      unreachedSince: Option.isNone(availability)
        ? null
        : yield* availability.value.unreachedSince(computer.computerId),
      gap: Option.match(database, {
        onNone: (): PeerProtocolGap => "none",
        onSome: (held) => peerProtocolGap(held, computer.computerId),
      }),
      askedToUpdateAt: Option.flatMap(database, (held) =>
        updateAskUnderway(held, computer.computerId, now),
      ),
      now,
    })
  })
