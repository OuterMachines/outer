import {
  normalizeToolProgramFailure,
  ToolProgramPrivateFault,
  type ToolProgramPrivateFault as ToolProgramPrivateFaultData,
  type ToolProgramPrivateFaultServiceApi,
} from "@outer/services/execution-surface"
import { Cause, Effect, Fiber, Schema, Scope } from "effect"

function privateFaultServiceError() {
  return normalizeToolProgramFailure({ source: "internal" })
}

const DEFAULT_PRIVATE_FAULT_RETENTION_MS = 24 * 60 * 60_000
const DEFAULT_PRIVATE_FAULT_MAX_COUNT = 1_024
const DEFAULT_PRIVATE_FAULT_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_PRIVATE_FAULT_MAINTENANCE_INTERVAL_MS = 60_000

type PrivateFaultServiceOptions = {
  readonly retentionMs?: number
  readonly maxCount?: number
  readonly maxBytes?: number
  readonly maintenanceIntervalMs?: number
  readonly now?: () => number
}

function estimatedFaultBytes(fault: ToolProgramPrivateFaultData): number {
  const encoded = [
    fault.correlationId,
    fault.diagnosticKind,
    fault.occurredAt,
    fault.expiresAt ?? "",
    fault.unsafeMessage ?? "",
    fault.stack ?? "",
  ].join("\n")
  let supplemental = ""
  try {
    supplemental = JSON.stringify({
      cause: fault.cause,
      unsafeInput: fault.unsafeInput,
      unsafeDetails: fault.unsafeDetails,
    })
  } catch {
    supplemental = "[unserializable private fault details]"
  }
  return new TextEncoder().encode(encoded + supplemental).byteLength
}

export function makeInMemoryToolProgramPrivateFaultService(
  options: PrivateFaultServiceOptions = {},
): Effect.Effect<ToolProgramPrivateFaultServiceApi, never, Scope.Scope> {
  return Effect.gen(function* () {
    const faults = new Map<
      string,
      { readonly fault: ToolProgramPrivateFaultData; readonly bytes: number }
    >()
    const retentionMs = Math.max(
      1,
      Math.trunc(options.retentionMs ?? DEFAULT_PRIVATE_FAULT_RETENTION_MS),
    )
    const maxCount = Math.max(
      1,
      Math.trunc(options.maxCount ?? DEFAULT_PRIVATE_FAULT_MAX_COUNT),
    )
    const maxBytes = Math.max(
      1,
      Math.trunc(options.maxBytes ?? DEFAULT_PRIVATE_FAULT_MAX_BYTES),
    )
    const maintenanceIntervalMs = Math.max(
      1,
      Math.trunc(
        options.maintenanceIntervalMs ??
          DEFAULT_PRIVATE_FAULT_MAINTENANCE_INTERVAL_MS,
      ),
    )
    const now = options.now ?? Date.now
    let retainedBytes = 0
    let lastMaintenanceFailure:
      | ReturnType<typeof privateFaultServiceError>
      | undefined

    const eraseExpired = (nowMs: number) => {
      let erased = 0
      for (const [correlationId, entry] of faults) {
        const expiresAtMs = Date.parse(entry.fault.expiresAt ?? "")
        if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) {
          faults.delete(correlationId)
          retainedBytes -= entry.bytes
          erased += 1
        }
      }
      return erased
    }

    const enforceBounds = () => {
      while (faults.size > maxCount || retainedBytes > maxBytes) {
        const oldest = faults.entries().next()
        if (oldest.done) break
        faults.delete(oldest.value[0])
        retainedBytes -= oldest.value[1].bytes
      }
    }

    const erase = (correlationIds: ReadonlyArray<string>) => {
      let erased = 0
      for (const correlationId of new Set(correlationIds)) {
        const entry = faults.get(correlationId)
        if (!entry) continue
        faults.delete(correlationId)
        retainedBytes -= entry.bytes
        erased += 1
      }
      return erased
    }

    const maintenanceFiber = yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep(maintenanceIntervalMs).pipe(
          Effect.andThen(
            Effect.sync(() => {
              eraseExpired(now())
              lastMaintenanceFailure = undefined
            }),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.sync(() => {
                  lastMaintenanceFailure = privateFaultServiceError()
                }),
          ),
        ),
      ),
    )

    const dispose = Effect.gen(function* () {
      yield* Fiber.interrupt(maintenanceFiber)
      faults.clear()
      retainedBytes = 0
    })
    yield* Effect.addFinalizer(() => dispose)

    return {
      record: (fault) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(
            ToolProgramPrivateFault,
          )(fault, { onExcessProperty: "error" }).pipe(
            Effect.mapError(() => privateFaultServiceError()),
          )
          const normalizedFault = Schema.decodeUnknownSync(
            ToolProgramPrivateFault,
          )({
            ...decoded,
            expiresAt:
              decoded.expiresAt ?? new Date(now() + retentionMs).toISOString(),
          })
          const previous = faults.get(normalizedFault.correlationId)
          if (previous) {
            faults.delete(normalizedFault.correlationId)
            retainedBytes -= previous.bytes
          }
          const bytes = estimatedFaultBytes(normalizedFault)
          faults.set(normalizedFault.correlationId, {
            fault: normalizedFault,
            bytes,
          })
          retainedBytes += bytes
          enforceBounds()
        }),
      get: (correlationId) =>
        correlationId.trim().length === 0
          ? Effect.fail(privateFaultServiceError())
          : Effect.succeed(faults.get(correlationId)?.fault),
      eraseExpired: (now) =>
        Effect.gen(function* () {
          const nowMs = Date.parse(now)
          if (!Number.isFinite(nowMs)) {
            return yield* Effect.fail(privateFaultServiceError())
          }
          return eraseExpired(nowMs)
        }),
      erase: (correlationIds) => Effect.sync(() => erase(correlationIds)),
      maintenanceFailure: () => Effect.succeed(lastMaintenanceFailure),
      dispose: () => dispose,
    }
  })
}
