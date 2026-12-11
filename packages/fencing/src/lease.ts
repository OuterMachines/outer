import { Schema } from "effect"

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PositiveCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const LeaseTimestamp = Schema.String.check(
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "Expected a valid lease timestamp.",
  ),
)

export const LeaseFenceSchema = Schema.Struct({
  generation: Count,
  epoch: Count,
})
export type LeaseFence = Schema.Schema.Type<typeof LeaseFenceSchema>

export const LeaseSchema = Schema.Struct({
  holder: Schema.String.check(Schema.isMinLength(1)),
  fence: LeaseFenceSchema,
  expiresAt: LeaseTimestamp,
})
export type Lease = Schema.Schema.Type<typeof LeaseSchema>

export const LeaseTimingSchema = Schema.Struct({
  termMs: PositiveCount,
  renewWithinMs: Count,
  clockAllowanceMs: Count,
}).check(
  Schema.makeFilter((timing) =>
    timing.renewWithinMs <= timing.termMs
      ? undefined
      : "renewWithinMs must not exceed termMs.",
  ),
)
export type LeaseTiming = Schema.Schema.Type<typeof LeaseTimingSchema>

export type LeaseFenceDifference = "generation" | "epoch" | null

function assertValidFence(fence: LeaseFence) {
  if (
    !Number.isSafeInteger(fence.generation) ||
    fence.generation < 0 ||
    !Number.isSafeInteger(fence.epoch) ||
    fence.epoch < 0
  ) {
    throw new RangeError(
      "Lease fence components must be non-negative safe integers.",
    )
  }
}

export function leaseFenceDifference(
  presented: LeaseFence,
  current: LeaseFence,
): LeaseFenceDifference {
  assertValidFence(presented)
  assertValidFence(current)
  if (presented.generation !== current.generation) return "generation"
  if (presented.epoch !== current.epoch) return "epoch"
  return null
}

export function compareLeaseFences(left: LeaseFence, right: LeaseFence) {
  assertValidFence(left)
  assertValidFence(right)
  if (left.generation !== right.generation)
    return left.generation < right.generation ? -1 : 1
  if (left.epoch !== right.epoch) return left.epoch < right.epoch ? -1 : 1
  return 0
}

export function leaseFenceAdmits(presented: LeaseFence, current: LeaseFence) {
  return leaseFenceDifference(presented, current) === null
}

export function leaseFenceSupersedes(next: LeaseFence, current: LeaseFence) {
  return compareLeaseFences(next, current) > 0
}

function instant(at: string | number) {
  return typeof at === "number" ? at : Date.parse(at)
}

export function leaseHeldAt(
  lease: Pick<Lease, "expiresAt">,
  at: string | number,
) {
  const when = instant(at)
  const until = Date.parse(lease.expiresAt)
  return Number.isFinite(when) && Number.isFinite(until) && when <= until
}

export function leaseTakeoverAt(
  lease: Pick<Lease, "expiresAt">,
  timing: Pick<LeaseTiming, "clockAllowanceMs">,
) {
  return Date.parse(lease.expiresAt) + timing.clockAllowanceMs
}

export function leaseOpenToTakeover(
  lease: Pick<Lease, "expiresAt">,
  at: string | number,
  timing: Pick<LeaseTiming, "clockAllowanceMs">,
) {
  const when = instant(at)
  const takeoverAt = leaseTakeoverAt(lease, timing)
  return (
    Number.isFinite(when) &&
    Number.isFinite(timing.clockAllowanceMs) &&
    timing.clockAllowanceMs >= 0 &&
    Number.isFinite(takeoverAt) &&
    when > takeoverAt
  )
}

export function leaseRenewalDueAt(
  lease: Pick<Lease, "expiresAt">,
  timing: Pick<LeaseTiming, "renewWithinMs">,
) {
  return Date.parse(lease.expiresAt) - timing.renewWithinMs
}

export function leaseRenewalDue(
  lease: Pick<Lease, "expiresAt">,
  at: string | number,
  timing: Pick<LeaseTiming, "renewWithinMs">,
) {
  const when = instant(at)
  const dueAt = leaseRenewalDueAt(lease, timing)
  return (
    Number.isFinite(when) &&
    Number.isFinite(timing.renewWithinMs) &&
    timing.renewWithinMs >= 0 &&
    Number.isFinite(dueAt) &&
    when >= dueAt
  )
}

export function takenLease(input: {
  readonly current: Lease | null
  readonly holder: string
  readonly at: number
  readonly timing: Pick<LeaseTiming, "termMs">
  readonly advance: "generation" | "epoch"
}): Lease {
  const fence = input.current?.fence ?? { generation: 0, epoch: 0 }
  assertValidFence(fence)
  if (input.current === null && input.advance === "epoch") {
    throw new RangeError(
      "Cannot advance lease epoch without an existing lease generation.",
    )
  }
  if (
    !Number.isFinite(input.at) ||
    !Number.isFinite(input.timing.termMs) ||
    input.timing.termMs <= 0
  ) {
    throw new RangeError("Lease timestamp and positive termMs must be finite.")
  }
  const expiresAtMs = input.at + input.timing.termMs
  const expiresAtDate = new Date(expiresAtMs)
  if (!Number.isFinite(expiresAtDate.getTime())) {
    throw new RangeError("Lease expiration timestamp is out of range.")
  }
  if (
    input.advance === "generation"
      ? fence.generation >= Number.MAX_SAFE_INTEGER
      : fence.epoch >= Number.MAX_SAFE_INTEGER
  ) {
    throw new RangeError("Lease fence counter reached MAX_SAFE_INTEGER.")
  }
  return {
    holder: input.holder,
    fence:
      input.advance === "generation"
        ? { generation: fence.generation + 1, epoch: 1 }
        : { generation: fence.generation, epoch: fence.epoch + 1 },
    expiresAt: expiresAtDate.toISOString(),
  }
}
