import { declaredJobExecution } from "#outer/execution-host/declared-job-profile"
import { availableParallelism, totalmem } from "node:os"
import type {
  ExecutionSurfaceOffer,
  ExecutionSurfaceResourceQuantities,
} from "@outer/gate/contracts/execution-surface-placement"
import type { DeclaredJobCapacityRequestSchema } from "@outer/gate/contracts/space-resources/job-peer"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, like, sum } from "drizzle-orm"
import { Effect } from "effect"
import { outerExecutionSurfaceReservations as reservations } from "#outer/database/execution-host-schema"
import type { spaceVmSizeAttemptCapacity } from "#outer/execution-host/space-vm-size"

type Minimums = typeof DeclaredJobCapacityRequestSchema.Type.resources
type Sized = ReturnType<typeof spaceVmSizeAttemptCapacity>
type Offer = Pick<ExecutionSurfaceOffer, "profile" | "capacity">

function flexible(offer: Offer) {
  return (
    declaredJobExecution(offer.profile, 0) === "host" &&
    !offer.profile.placeCapabilities?.defaultAttemptCapacity
  )
}

function units(cpu: number, memory: number, offer: Offer) {
  const slot = offer.capacity.attemptSize
  return Math.max(
    Math.ceil(cpu / slot.cpuMillis),
    Math.ceil(memory / slot.memoryBytes),
  )
}

export function jobAllocation(
  offer: Offer,
  sized: Sized,
  requested?: Minimums,
) {
  const { attemptSize, maximumAttemptDurationMs } = offer.capacity
  if (sized && !sized.fits) return undefined
  const adjustable = flexible(offer)
  const cpu = sized?.cpuMillis ?? attemptSize.cpuMillis
  const memory = sized?.memoryBytes ?? attemptSize.memoryBytes
  const cpuMillis = Math.max(cpu, requested?.cpuMillis ?? 0)
  const memoryBytes = Math.max(
    adjustable ? Math.max(1, Math.floor(memory * 0.9)) : memory,
    requested?.memoryBytes ?? 0,
  )
  if (!adjustable && (cpuMillis > cpu || memoryBytes > memory)) return undefined
  const concurrentAttempts = adjustable
    ? units(cpuMillis, memoryBytes, offer)
    : (sized?.slots ?? 1)
  return {
    cpuMillis,
    memoryBytes,
    concurrentAttempts,
    storageBytes: Math.max(1, Math.floor(attemptSize.storageBytes * 0.9)),
    maximumDurationMs: Math.min(30 * 60 * 1000, maximumAttemptDurationMs),
  }
}

export function fitsJobAllocation(
  offer: Offer,
  sized: Sized,
  resources: ExecutionSurfaceResourceQuantities,
) {
  const { cpuMillis, memoryBytes, concurrentAttempts } = resources
  const { attemptSize, maximumAttemptDurationMs } = offer.capacity
  if (
    resources.storageBytes > attemptSize.storageBytes ||
    resources.maximumDurationMs > maximumAttemptDurationMs
  )
    return false
  if (sized)
    return (
      sized.fits &&
      cpuMillis === sized.cpuMillis &&
      memoryBytes === sized.memoryBytes &&
      concurrentAttempts === sized.slots
    )
  if (!flexible(offer))
    return (
      concurrentAttempts === 1 &&
      cpuMillis <= attemptSize.cpuMillis &&
      memoryBytes <= attemptSize.memoryBytes
    )
  return (
    concurrentAttempts <= availableParallelism() &&
    units(cpuMillis, memoryBytes, offer) <= concurrentAttempts
  )
}

export function declaredJobRoom(
  database: SqliteGatewayDatabaseService,
  offer: ExecutionSurfaceOffer,
  allocation: ExecutionSurfaceResourceQuantities,
  at: string,
) {
  return Effect.gen(function* () {
    const held = yield* database.db
      .select({
        slots: sum(reservations.concurrentAttempts).mapWith(Number),
        cpu: sum(reservations.cpuMillis).mapWith(Number),
        memory: sum(reservations.memoryBytes).mapWith(Number),
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.targetComputerId, offer.targetComputer.computerId),
          eq(reservations.status, "active"),
          gt(reservations.expiresAt, at),
          like(reservations.reservationId, "declared-job:%"),
        ),
      )
      .get()
    const cores = availableParallelism()
    const slots = flexible(offer)
      ? Math.floor((cores - (held?.slots ?? 0)) / allocation.concurrentAttempts)
      : (offer.capacity.attempts ?? 1)
    return Math.max(
      0,
      Math.min(
        slots,
        Math.floor((cores * 1_000 - (held?.cpu ?? 0)) / allocation.cpuMillis),
        Math.floor((totalmem() - (held?.memory ?? 0)) / allocation.memoryBytes),
      ),
    )
  })
}
