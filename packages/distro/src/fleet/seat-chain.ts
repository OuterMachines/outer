import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  applyFleetSeatTransition,
  decodeFleetSeatTransition,
  fleetSeatCheckpointOf,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  type FleetSeatEnvelope,
  type FleetSeatTransition,
} from "@outer/gate/contracts/fleet-seat"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Data, Effect } from "effect"

export type SeatChainBreakReason =
  | "disconnected"
  | "diverged"
  | "not_inline"
  | "not_contract"
  | "wrong_writer"
  | "regressed"
  | "refused"

export class SeatChainBroken extends Data.TaggedError("SeatChainBroken")<{
  readonly reason: SeatChainBreakReason
  readonly refusal?: string
  readonly cause?: unknown
}> {}

type SeatChainLink<F> = {
  readonly fact: F
  readonly prior: FleetSeatEnvelope
  readonly transition: FleetSeatTransition
  readonly seat: FleetSeatEnvelope
}

type SeatChainWalk<F> = {
  readonly factId: string
  readonly seat: FleetSeatEnvelope
  readonly links: ReadonlyArray<SeatChainLink<F>>
  readonly settled: boolean
}

function seatTransitionWriter(
  seat: FleetSeatEnvelope,
  transition: FleetSeatTransition,
) {
  return transition.kind === "record_handoff_readiness"
    ? seat.handoff?.targetComputer.computerId
    : transition.kind === "begin_recovery"
      ? transition.targetComputer.computerId
      : transition.kind === "commit_recovery"
        ? seat.recovery?.targetComputer.computerId
        : seat.holderComputer.computerId
}

export function seatFactWrittenBy(
  envelope: FleetFactEnvelope,
  seat: FleetSeatEnvelope,
  writer: string | undefined,
) {
  const author = envelope.payload.author
  return (
    writer !== undefined &&
    ownerPrincipalRefsEqual(author.owner, seat.recoveryAuthority.owner) &&
    author.computer.computerId === writer
  )
}

function seatFactDependencies(envelope: FleetFactEnvelope) {
  const previous = envelope.payload.stream.previousFact
  return new Set([
    ...envelope.payload.causalParents.map(({ factId }) => factId),
    ...(previous === null ? [] : [previous.factId]),
  ])
}

function inlineTransition(envelope: FleetFactEnvelope) {
  const payload = envelope.payload.payload
  if (payload.kind !== "inline")
    return Effect.fail(new SeatChainBroken({ reason: "not_inline" }))
  return Effect.try({
    try: () => decodeFleetSeatTransition(payload.value),
    catch: (cause) => new SeatChainBroken({ reason: "not_contract", cause }),
  })
}

export function walkSeatChain<F>(input: {
  readonly fromFactId: string
  readonly from: FleetSeatEnvelope
  readonly transitions: ReadonlyArray<F>
  readonly envelopeOf: (fact: F) => FleetFactEnvelope
  readonly until?: string
}): Effect.Effect<SeatChainWalk<F>, SeatChainBroken> {
  return Effect.gen(function* () {
    const pending = new Set(
      input.transitions.map((fact) => input.envelopeOf(fact).factId),
    )
    const dependents = new Map<string, Array<F>>()
    for (const fact of input.transitions)
      for (const factId of seatFactDependencies(input.envelopeOf(fact))) {
        const group = dependents.get(factId) ?? []
        group.push(fact)
        dependents.set(factId, group)
      }
    const links: Array<SeatChainLink<F>> = []
    let factId = input.fromFactId
    let seat = input.from
    while (
      input.until === undefined ? pending.size > 0 : factId !== input.until
    ) {
      const candidates = (dependents.get(factId) ?? []).filter((fact) => {
        const envelope = input.envelopeOf(fact)
        return (
          pending.has(envelope.factId) &&
          [...seatFactDependencies(envelope)].every(
            (parent) => !pending.has(parent),
          )
        )
      })
      const next = candidates[0]
      if (candidates.length !== 1 || next === undefined)
        return yield* Effect.fail(
          new SeatChainBroken({
            reason: candidates.length === 0 ? "disconnected" : "diverged",
          }),
        )
      const envelope = input.envelopeOf(next)
      if (
        envelope.payload.recordSchemaVersion ===
        FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION
      ) {
        const checkpoint = fleetSeatCheckpointOf(envelope)
        if (checkpoint === undefined)
          return yield* Effect.fail(
            new SeatChainBroken({ reason: "not_contract" }),
          )
        if (
          checkpoint.through.factId !== factId ||
          canonicalJson(checkpoint.seat) !== canonicalJson(seat)
        )
          return yield* Effect.fail(
            new SeatChainBroken({ reason: "refused", refusal: "checkpoint" }),
          )
        factId = envelope.factId
        pending.delete(envelope.factId)
        continue
      }
      const transition = yield* inlineTransition(envelope)
      if (
        !seatFactWrittenBy(
          envelope,
          seat,
          seatTransitionWriter(seat, transition),
        )
      )
        return yield* Effect.fail(
          new SeatChainBroken({ reason: "wrong_writer" }),
        )
      const occurredAt = Date.parse(transition.occurredAt)
      const updatedAt = Date.parse(seat.updatedAt)
      if (
        !Number.isFinite(occurredAt) ||
        !Number.isFinite(updatedAt) ||
        occurredAt < updatedAt
      )
        return yield* Effect.fail(new SeatChainBroken({ reason: "regressed" }))
      const result = applyFleetSeatTransition(seat, transition)
      if (result.status === "refused")
        return yield* Effect.fail(
          new SeatChainBroken({ reason: "refused", refusal: result.code }),
        )
      links.push({ fact: next, prior: seat, transition, seat: result.seat })
      factId = envelope.factId
      seat = result.seat
      pending.delete(envelope.factId)
    }
    return { factId, seat, links, settled: pending.size === 0 }
  })
}
