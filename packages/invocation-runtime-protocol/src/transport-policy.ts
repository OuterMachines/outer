import { Schema } from "effect"

const RUNNER_TRANSPORT_POLICY_SCHEMA_VERSION =
  "runner-transport-policy.v1" as const

const PositiveSafeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

const DirectionalLimitSchema = Schema.Struct({
  hostToRunner: PositiveSafeInteger,
  runnerToHost: PositiveSafeInteger,
})

export const MAX_RUNNER_TRANSPORT_QUEUED_FRAMES = 1_024
const MAX_RUNNER_TRANSPORT_QUEUED_BYTES = 64 * 1_024 * 1_024
const MAX_RUNNER_TRANSPORT_CORRELATED_OPERATIONS = 1_024

export const BOOTSTRAP_RUNNER_TRANSPORT_POLICY: RunnerTransportPolicy = {
  schemaVersion: RUNNER_TRANSPORT_POLICY_SCHEMA_VERSION,
  maxQueuedFrames: {
    hostToRunner: MAX_RUNNER_TRANSPORT_QUEUED_FRAMES,
    runnerToHost: MAX_RUNNER_TRANSPORT_QUEUED_FRAMES,
  },
  maxQueuedBytes: {
    hostToRunner: MAX_RUNNER_TRANSPORT_QUEUED_BYTES,
    runnerToHost: MAX_RUNNER_TRANSPORT_QUEUED_BYTES,
  },
  reservedCriticalFrames: { hostToRunner: 1, runnerToHost: 1 },
  reservedCriticalBytes: { hostToRunner: 1, runnerToHost: 1 },
  maxInFlightCorrelatedOperations: MAX_RUNNER_TRANSPORT_CORRELATED_OPERATIONS,
}

/**
 * One host-admitted capacity contract for the length-prefixed runner wire.
 * All values are finite and travel in executor.open so the host and guest apply
 * the same backlog, priority-reserve, and correlation ceilings.
 */
export const RunnerTransportPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNNER_TRANSPORT_POLICY_SCHEMA_VERSION),
  maxQueuedFrames: DirectionalLimitSchema,
  maxQueuedBytes: DirectionalLimitSchema,
  reservedCriticalFrames: DirectionalLimitSchema,
  reservedCriticalBytes: DirectionalLimitSchema,
  maxInFlightCorrelatedOperations: PositiveSafeInteger,
}).check(
  Schema.makeFilter((policy) => {
    for (const direction of ["hostToRunner", "runnerToHost"] as const) {
      if (
        policy.reservedCriticalFrames[direction] >=
        policy.maxQueuedFrames[direction]
      ) {
        return `Runner transport ${direction} critical frame reserve must be smaller than total frame capacity.`
      }
      if (
        policy.reservedCriticalBytes[direction] >=
        policy.maxQueuedBytes[direction]
      ) {
        return `Runner transport ${direction} critical byte reserve must be smaller than total byte capacity.`
      }
      if (
        policy.maxQueuedFrames[direction] >
          MAX_RUNNER_TRANSPORT_QUEUED_FRAMES ||
        policy.maxQueuedBytes[direction] > MAX_RUNNER_TRANSPORT_QUEUED_BYTES
      ) {
        return `Runner transport ${direction} override exceeds the host admission ceiling.`
      }
    }
    if (
      policy.maxInFlightCorrelatedOperations >
      MAX_RUNNER_TRANSPORT_CORRELATED_OPERATIONS
    ) {
      return "Runner transport override exceeds the host admission ceiling."
    }
    return undefined
  }),
)
export type RunnerTransportPolicy = Schema.Schema.Type<
  typeof RunnerTransportPolicySchema
>

export const DEFAULT_RUNNER_TRANSPORT_POLICY: RunnerTransportPolicy = {
  schemaVersion: RUNNER_TRANSPORT_POLICY_SCHEMA_VERSION,
  maxQueuedFrames: {
    hostToRunner: 256,
    runnerToHost: 256,
  },
  maxQueuedBytes: {
    hostToRunner: 16 * 1_024 * 1_024,
    runnerToHost: 16 * 1_024 * 1_024,
  },
  reservedCriticalFrames: {
    hostToRunner: 16,
    runnerToHost: 16,
  },
  reservedCriticalBytes: {
    hostToRunner: 1 * 1_024 * 1_024,
    runnerToHost: 1 * 1_024 * 1_024,
  },
  maxInFlightCorrelatedOperations: 128,
}

export const decodeRunnerTransportPolicy = Schema.decodeUnknownSync(
  RunnerTransportPolicySchema,
  { onExcessProperty: "error" },
)

export type RunnerTransportDirection = "hostToRunner" | "runnerToHost"
export type RunnerTransportPriority = "ordinary" | "critical"

export type RunnerTransportRefusal = "saturated" | "too_large"

export class RunnerTransportResourceExhaustedError extends Error {
  readonly code = "runner_transport_resource_exhausted" as const
  readonly refusal: RunnerTransportRefusal

  constructor(message: string, refusal: RunnerTransportRefusal = "saturated") {
    super(message)
    this.name = "RunnerTransportResourceExhaustedError"
    this.refusal = refusal
  }
}

export const RUNNER_ENVELOPE_TOO_LARGE_REFUSAL = "envelope_too_large" as const

const RunnerTransportRefusalSchema = (refusal: RunnerTransportRefusal) =>
  Schema.Struct({
    code: Schema.Literal("runner_transport_resource_exhausted"),
    refusal: Schema.Literal(refusal),
    message: Schema.String,
  })

const isTooLargeRefusal = Schema.is(RunnerTransportRefusalSchema("too_large"))
const isSaturatedRefusal = Schema.is(RunnerTransportRefusalSchema("saturated"))

export const isRunnerEnvelopeTooLarge = (
  cause: unknown,
): cause is RunnerTransportResourceExhaustedError =>
  cause instanceof Error && isTooLargeRefusal(cause)

export const isRunnerTransportSaturated = (
  cause: unknown,
): cause is RunnerTransportResourceExhaustedError =>
  cause instanceof Error && isSaturatedRefusal(cause)

const MEGABYTE = 1_000_000

const megabytes = (bytes: number) => `${(bytes / MEGABYTE).toFixed(1)} MB`

export function runnerEnvelopeCeilingBytes(
  policy: RunnerTransportPolicy,
  direction: RunnerTransportDirection,
  priority: RunnerTransportPriority,
) {
  return (
    policy.maxQueuedBytes[direction] -
    (priority === "ordinary" ? policy.reservedCriticalBytes[direction] : 0)
  )
}

function envelopeDescription(kind: string) {
  switch (kind) {
    case "executor.model.request":
      return "model request"
    case "host.rpc.request":
      return "request to Outer"
    case "host.rpc.response":
      return "answer from Outer"
    case "host.rpc.stream":
      return "streamed answer from Outer"
    case "executor.model.stream":
      return "streamed model answer"
    case "runner.event":
      return "event"
    case "runner.final":
      return "final output"
    default:
      return `${kind} message`
  }
}

export function runnerEnvelopeTooLarge(input: {
  readonly kind: string
  readonly encodedBytes: number
  readonly ceilingBytes: number
}) {
  const what = envelopeDescription(input.kind)
  return new RunnerTransportResourceExhaustedError(
    `This ${what} is ${megabytes(input.encodedBytes)}, larger than the ${megabytes(input.ceilingBytes)} one message between the sandbox and Outer can carry.`,
    "too_large",
  )
}

export type RunnerTransportReservation = {
  readonly release: () => void
}

type RunnerTransportAdmissionSnapshot = {
  readonly queuedFrames: Record<RunnerTransportDirection, number>
  readonly queuedBytes: Record<RunnerTransportDirection, number>
  readonly inFlightCorrelatedOperations: number
}

function oneShotRelease(release: () => void): () => void {
  let released = false
  return () => {
    if (released) return
    released = true
    release()
  }
}

/**
 * Synchronous admission is intentional: JavaScript cannot interleave between
 * the capacity check and reservation, so a non-waiting stream producer either
 * owns bounded capacity immediately or receives one stable refusal.
 */
export function makeRunnerTransportAdmission(policy: RunnerTransportPolicy) {
  const queuedFrames = {
    hostToRunner: 0,
    runnerToHost: 0,
  }
  const queuedBytes = {
    hostToRunner: 0,
    runnerToHost: 0,
  }
  let inFlightCorrelatedOperations = 0
  let releases: Array<() => void> = []

  const wake = () => {
    const waiting = releases
    releases = []
    for (const resume of waiting) resume()
  }

  const released = () =>
    new Promise<void>((resume) => {
      releases.push(resume)
    })

  const reserveFrame = (input: {
    readonly direction: RunnerTransportDirection
    readonly encodedBytes: number
    readonly priority: RunnerTransportPriority
    readonly kind?: string
  }): RunnerTransportReservation => {
    if (!Number.isSafeInteger(input.encodedBytes) || input.encodedBytes < 1) {
      throw new RunnerTransportResourceExhaustedError(
        `Runner transport refused an encoded frame of ${input.encodedBytes} bytes.`,
      )
    }
    const direction = input.direction
    const frameCeiling =
      policy.maxQueuedFrames[direction] -
      (input.priority === "ordinary"
        ? policy.reservedCriticalFrames[direction]
        : 0)
    const byteCeiling = runnerEnvelopeCeilingBytes(
      policy,
      direction,
      input.priority,
    )
    if (input.encodedBytes > byteCeiling)
      throw runnerEnvelopeTooLarge({
        kind: input.kind ?? direction,
        encodedBytes: input.encodedBytes,
        ceilingBytes: byteCeiling,
      })
    if (
      queuedFrames[direction] + 1 > frameCeiling ||
      (queuedFrames[direction] > 0 &&
        queuedBytes[direction] + input.encodedBytes > byteCeiling)
    ) {
      throw new RunnerTransportResourceExhaustedError(
        `Runner transport ${direction} ${input.priority} backlog is saturated.`,
      )
    }
    queuedFrames[direction] += 1
    queuedBytes[direction] += input.encodedBytes
    return {
      release: oneShotRelease(() => {
        queuedFrames[direction] -= 1
        queuedBytes[direction] -= input.encodedBytes
        wake()
      }),
    }
  }

  const reserveCorrelatedOperation = (): RunnerTransportReservation => {
    if (
      inFlightCorrelatedOperations + 1 >
      policy.maxInFlightCorrelatedOperations
    ) {
      throw new RunnerTransportResourceExhaustedError(
        "Runner transport correlated-operation capacity is saturated.",
      )
    }
    inFlightCorrelatedOperations += 1
    return {
      release: oneShotRelease(() => {
        inFlightCorrelatedOperations -= 1
      }),
    }
  }

  const snapshot = (): RunnerTransportAdmissionSnapshot => ({
    queuedFrames: { ...queuedFrames },
    queuedBytes: { ...queuedBytes },
    inFlightCorrelatedOperations,
  })

  return {
    reserveFrame,
    reserveCorrelatedOperation,
    snapshot,
    released,
    wake,
  }
}

export type RunnerTransportAdmission = ReturnType<
  typeof makeRunnerTransportAdmission
>

function abortedBecause(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(String(signal.reason))
}

export function makeRunnerCorrelatedOperationBudget(limit: () => number) {
  let inFlight = 0
  const waiting = new Set<() => void>()

  const wake = () => {
    const resumed = Array.from(waiting)
    waiting.clear()
    for (const resume of resumed) resume()
  }

  const freed = (signal: AbortSignal) =>
    new Promise<void>((resume) => {
      const done = () => {
        waiting.delete(done)
        signal.removeEventListener("abort", done)
        resume()
      }
      waiting.add(done)
      signal.addEventListener("abort", done, { once: true })
    })

  const reserve = async (
    signal: AbortSignal,
  ): Promise<RunnerTransportReservation> => {
    while (inFlight + 1 > limit()) {
      if (signal.aborted) throw abortedBecause(signal)
      await freed(signal)
    }
    if (signal.aborted) throw abortedBecause(signal)
    inFlight += 1
    return {
      release: oneShotRelease(() => {
        inFlight -= 1
        wake()
      }),
    }
  }

  return { reserve }
}

export type RunnerCorrelatedOperationBudget = ReturnType<
  typeof makeRunnerCorrelatedOperationBudget
>
