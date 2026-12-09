import type {
  FleetGatewayInstance,
  FleetGatewayTwins,
} from "@outer/gate/contracts/fleet-fact-sync"
import { FLEET_GATEWAY_INSTANCE_MAX_STANDING_DOWN } from "@outer/gate/contracts/fleet-fact-sync"
import { gatewayStoodDown, standDown } from "#outer/lead/stand-down"
export { gatewayStoodDown } from "#outer/lead/stand-down"
import { Clock, Effect, Option } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const GATEWAY_INSTANCE_LIVE_MILLIS = 90_000
const GATEWAY_TWIN_MARGIN_MILLIS = 10_000
const GATEWAY_INSTANCE_WOKE_AFTER_GAP_MILLIS = 20_000
const GATEWAY_INSTANCE_WATCH_MILLIS = 60_000
const INSTANCES_KEPT = 8

type Heard = {
  readonly instance: FleetGatewayInstance
  readonly firstAt: number
  lastAt: number
  answeredCallAt: number
}

type ComputerInstances = {
  readonly heard: Map<string, Heard>
  reported: string
}

type InstanceState = {
  own: FleetGatewayInstance | undefined
  wallAt: number
  awakeAt: number
  readonly computers: Map<string, ComputerInstances>
  readonly stayedFor: Map<string, string>
  readonly checkedAfter: Set<string>
  readonly watchedBy: Map<string, number>
  readonly stayed: Set<(input: GatewayTwinStayed) => Effect.Effect<void>>
}

type GatewayTwinStayed = {
  readonly pairId: string
  readonly standsDown: ReadonlyArray<FleetGatewayInstance>
  readonly firstTold: boolean
}

const state: InstanceState = {
  own: undefined,
  wallAt: 0,
  awakeAt: 0,
  computers: new Map(),
  stayedFor: new Map(),
  checkedAfter: new Set(),
  watchedBy: new Map(),
  stayed: new Set(),
}

const awakeMillis = Clock.monotonicTimeNanos.pipe(
  Effect.map((nanos) => Number(nanos / 1_000_000n)),
)

const drawInstance = (at: number) =>
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = yield* crypto.randomBytes(16).pipe(Effect.orDie)
    return {
      instanceId: Hex.encode(bytes),
      since: new Date(at).toISOString(),
    } satisfies FleetGatewayInstance
  })

export const ownGatewayInstance = Effect.gen(function* () {
  const wall = yield* Clock.currentTimeMillis
  const awake = yield* awakeMillis
  const known = state.own
  const slept =
    known !== undefined &&
    wall - state.wallAt - (awake - state.awakeAt) >
      GATEWAY_INSTANCE_WOKE_AFTER_GAP_MILLIS
  state.wallAt = wall
  state.awakeAt = awake
  if (known !== undefined && !slept) return known
  const drawn = yield* drawInstance(wall)
  if (state.own !== known && state.own !== undefined) return state.own
  state.own = drawn
  if (known !== undefined)
    yield* Effect.logInfo(
      "This computer slept or was resumed from a snapshot, so it speaks to its paired computers as a new running copy of itself.",
      { previous: known.instanceId, instance: drawn.instanceId },
    )
  return drawn
})

const sameInstance = (
  left: FleetGatewayInstance,
  right: FleetGatewayInstance,
) => left.instanceId === right.instanceId && left.since === right.since

const earlier = (left: FleetGatewayInstance, right: FleetGatewayInstance) =>
  left.since === right.since
    ? left.instanceId < right.instanceId
    : left.since < right.since

const overlap = (left: Heard, right: Heard) =>
  left !== right &&
  Math.min(left.answeredCallAt, right.answeredCallAt) >=
    Math.max(left.firstAt, right.firstAt) + GATEWAY_TWIN_MARGIN_MILLIS

const verdictOf = (
  computer: ComputerInstances | undefined,
  now: number,
): FleetGatewayTwins | null => {
  if (computer === undefined) return null
  const live = [...computer.heard.values()]
    .filter((heard) => now - heard.lastAt <= GATEWAY_INSTANCE_LIVE_MILLIS)
    .sort((a, b) => (earlier(a.instance, b.instance) ? -1 : 1))
  const winner = live.find((left) => live.some((right) => overlap(left, right)))
  if (winner === undefined) return null
  return {
    stays: winner.instance,
    standsDown: live
      .filter((other) => overlap(winner, other))
      .slice(0, FLEET_GATEWAY_INSTANCE_MAX_STANDING_DOWN)
      .map((heard) => heard.instance),
  }
}

export const gatewayAwakeMillis = awakeMillis

export const heardGatewayInstance = (input: {
  readonly computerId: string
  readonly name: string
  readonly instance: FleetGatewayInstance
  readonly answeringCallFrom: number
}) =>
  Effect.gen(function* () {
    const now = yield* awakeMillis
    const computer = state.computers.get(input.computerId) ?? {
      heard: new Map<string, Heard>(),
      reported: "",
    }
    state.computers.set(input.computerId, computer)
    const previous = computer.heard.get(input.instance.instanceId)
    const known =
      previous !== undefined &&
      now - previous.lastAt <= GATEWAY_INSTANCE_LIVE_MILLIS
        ? previous
        : undefined
    const heard = known ?? {
      instance: input.instance,
      firstAt: now,
      lastAt: now,
      answeredCallAt: Number.NEGATIVE_INFINITY,
    }
    heard.lastAt = now
    heard.answeredCallAt = Math.max(
      heard.answeredCallAt,
      input.answeringCallFrom,
    )
    computer.heard.set(input.instance.instanceId, heard)
    for (const [instanceId, other] of computer.heard)
      if (
        now - other.lastAt > GATEWAY_INSTANCE_LIVE_MILLIS &&
        instanceId !== input.instance.instanceId
      ) {
        computer.heard.delete(instanceId)
      }
    while (computer.heard.size > INSTANCES_KEPT) {
      const oldest = [...computer.heard.values()].reduce((left, right) =>
        left.lastAt <= right.lastAt ? left : right,
      )
      computer.heard.delete(oldest.instance.instanceId)
    }
    const verdict = verdictOf(computer, now)
    const reported =
      verdict === null
        ? ""
        : JSON.stringify([
            verdict.stays.instanceId,
            verdict.standsDown.map((instance) => instance.instanceId),
          ])
    if (reported === computer.reported) return
    computer.reported = reported
    if (verdict !== null)
      yield* Effect.logWarning(
        `Two copies of ${input.name} are running at once with one identity and both answer this computer, as when Outer's data folder is copied to another computer or a VM snapshot is started beside its original. This computer tells both that the copy running since ${verdict.stays.since} stays and that the other stands down, so only one of them signs as ${input.name}.`,
        {
          event: "fleet.gateway_twins",
          computerId: input.computerId,
          stays: verdict.stays,
          standsDown: verdict.standsDown,
        },
      )
  })

export const latestGatewayInstanceOf = (computerId: string) =>
  Effect.sync(() => {
    const computer = state.computers.get(computerId)
    if (computer === undefined) return undefined
    let latest: Heard | undefined
    for (const heard of computer.heard.values())
      if (latest === undefined || heard.lastAt >= latest.lastAt) latest = heard
    return latest?.instance.instanceId
  })

export const gatewayTwinsOf = (computerId: string) =>
  awakeMillis.pipe(
    Effect.map((now) => verdictOf(state.computers.get(computerId), now)),
  )

export const onGatewayTwinStayed = (
  hook: (input: GatewayTwinStayed) => Effect.Effect<void>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      state.stayed.add(hook)
    }),
    () =>
      Effect.sync(() => {
        state.stayed.delete(hook)
      }),
  )

export const gatewayInstanceWatchOf = (computerId: string) =>
  awakeMillis.pipe(
    Effect.map((now) => {
      const computer = state.computers.get(computerId)
      const live =
        computer === undefined
          ? 0
          : [...computer.heard.values()].filter(
              (heard) => now - heard.lastAt <= GATEWAY_INSTANCE_LIVE_MILLIS,
            ).length
      return live >= 2
    }),
  )

export const gatewayInstanceWatched = awakeMillis.pipe(
  Effect.map((now) =>
    [...state.watchedBy.values()].some((until) => now < until),
  ),
)

export const watchedByPeer = (computerId: string, watch: boolean) =>
  watch
    ? awakeMillis.pipe(
        Effect.map((now) => {
          state.watchedBy.set(computerId, now + GATEWAY_INSTANCE_WATCH_MILLIS)
        }),
      )
    : Effect.void

function stoodDownSentence(input: {
  readonly stays: FleetGatewayInstance
  readonly witness: string
}) {
  return `This copy of the computer stopped signing: another copy of it, with the same Outer data and identity, has been running since ${input.stays.since}, and ${input.witness} hears both. Two copies of one computer would sign different records as the same computer, so this copy records nothing and runs no Task. Quit Outer on one of the two; to keep this one, quit Outer on the other copy and then restart Outer here.`
}

export const toldGatewayTwins = (input: {
  readonly pairId: string
  readonly witness: string
  readonly twins: FleetGatewayTwins | null
}) =>
  Effect.gen(function* () {
    const twins = input.twins
    if (twins === null || Option.isSome(gatewayStoodDown())) return
    const distinct = new Set(
      [twins.stays, ...twins.standsDown].map((instance) => instance.instanceId),
    )
    if (
      distinct.size !== twins.standsDown.length + 1 ||
      !twins.standsDown.every((instance) => earlier(twins.stays, instance))
    )
      return
    const own = yield* ownGatewayInstance
    if (twins.standsDown.some((instance) => sameInstance(instance, own))) {
      const sentence = stoodDownSentence({
        stays: twins.stays,
        witness: input.witness,
      })
      yield* Effect.uninterruptible(
        standDown(sentence).pipe(
          Effect.andThen(
            Effect.logError(sentence, {
              event: "fleet.gateway_stood_down",
              instance: own,
              stays: twins.stays,
              witness: input.witness,
            }),
          ),
        ),
      )
      return
    }
    if (!sameInstance(twins.stays, own)) return
    const told = JSON.stringify(
      twins.standsDown.map((instance) => instance.instanceId),
    )
    if (state.stayedFor.get(input.pairId) === told) return
    state.stayedFor.set(input.pairId, told)
    const firstTold = !state.checkedAfter.has(told)
    state.checkedAfter.add(told)
    yield* Effect.logWarning(
      `${input.witness} hears another running copy of this computer, with the same Outer data and identity, and has told it to stand down; this copy, running since ${own.since}, stays and offers its addresses again so that ${input.witness} reaches this copy.`,
      {
        event: "fleet.gateway_twin_stays",
        instance: own,
        standsDown: twins.standsDown,
      },
    )
    yield* Effect.forEach(
      [...state.stayed],
      (hook) =>
        hook({
          pairId: input.pairId,
          standsDown: twins.standsDown,
          firstTold,
        }),
      { discard: true },
    )
  })
