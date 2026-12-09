import { Schema } from "effect"

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const LeaseFenceSchema = Schema.Struct({
  generation: Count,
  epoch: Count,
})
export type LeaseFence = Schema.Schema.Type<typeof LeaseFenceSchema>

export const LeaseSchema = Schema.Struct({
  holder: Schema.String,
  fence: LeaseFenceSchema,
  expiresAt: Schema.String,
})
export type Lease = Schema.Schema.Type<typeof LeaseSchema>

export const LeaseTimingSchema = Schema.Struct({
  termMs: Count,
  renewWithinMs: Count,
  clockAllowanceMs: Count,
})
export type LeaseTiming = Schema.Schema.Type<typeof LeaseTimingSchema>

export type LeaseFenceDifference = "generation" | "epoch" | null

export function leaseFenceDifference(
  presented: LeaseFence,
  current: LeaseFence,
): LeaseFenceDifference {
  if (presented.generation !== current.generation) return "generation"
  if (presented.epoch !== current.epoch) return "epoch"
  return null
}

export function compareLeaseFences(left: LeaseFence, right: LeaseFence) {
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
  return instant(at) >= leaseTakeoverAt(lease, timing)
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
  return instant(at) >= leaseRenewalDueAt(lease, timing)
}

export function takenLease(input: {
  readonly current: Lease | null
  readonly holder: string
  readonly at: number
  readonly timing: Pick<LeaseTiming, "termMs">
  readonly advance: "generation" | "epoch"
}): Lease {
  const fence = input.current?.fence ?? { generation: 0, epoch: 0 }
  return {
    holder: input.holder,
    fence:
      input.advance === "generation"
        ? { generation: fence.generation + 1, epoch: 1 }
        : { generation: fence.generation, epoch: fence.epoch + 1 },
    expiresAt: new Date(input.at + input.timing.termMs).toISOString(),
  }
}
