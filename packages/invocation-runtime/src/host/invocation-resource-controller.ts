import type {
  RunnerCancellationStop,
  RunnerErrorStopReason,
  RunnerAttemptResourceCounters,
  RunnerModelUsage,
  RunnerTerminationEvidenceProposal,
} from "@outer/invocation-runtime-protocol"
import type { SandboxRunOutput } from "../types/index.js"
import { Predicate } from "effect"

type InvocationRuntimeTermination = NonNullable<SandboxRunOutput["termination"]>
type AttemptResourceTokenUsage = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly modelTokens: number
}
type TerminationEvidenceMetadata = NonNullable<
  RunnerTerminationEvidenceProposal["metadata"]
>
type InvocationRuntimeResourceControllerInput = {
  readonly counters: RunnerAttemptResourceCounters
  readonly cancellationRef: string
  readonly cancellationSignal: AbortSignal
  readonly cancellationReason: () => string | undefined
}

const NO_USAGE: RunnerAttemptResourceCounters = {
  modelTurns: 0,
  modelProviderAttempts: 0,
  modelTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  toolCalls: 0,
  wallClockMs: 0,
}

function nonNegativeInteger(value: unknown): number {
  return Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0
    ? value
    : 0
}

function modelTokensFromUsage(
  usage: RunnerModelUsage | undefined,
): AttemptResourceTokenUsage {
  const inputTokens = nonNegativeInteger(usage?.inputTokens ?? usage?.input)
  const outputTokens = nonNegativeInteger(usage?.outputTokens ?? usage?.output)
  const explicitTotal = nonNegativeInteger(usage?.totalTokens ?? usage?.total)
  return {
    inputTokens,
    outputTokens,
    modelTokens: explicitTotal || inputTokens + outputTokens,
  }
}

export class InvocationRuntimeStopError extends Error {
  readonly termination: InvocationRuntimeTermination
  readonly usage: RunnerAttemptResourceCounters
  readonly evidenceProposals: ReadonlyArray<RunnerTerminationEvidenceProposal>

  constructor(input: {
    readonly message: string
    readonly termination: InvocationRuntimeTermination
    readonly usage: RunnerAttemptResourceCounters
    readonly evidenceProposals: ReadonlyArray<RunnerTerminationEvidenceProposal>
  }) {
    super(input.message)
    this.name = "InvocationRuntimeStopError"
    this.termination = input.termination
    this.usage = input.usage
    this.evidenceProposals = input.evidenceProposals
  }
}

export class InvocationRuntimeResourceController {
  readonly cancellationRef: string
  readonly cancellationSignal: AbortSignal

  private readonly cancellationReason: () => string | undefined
  private readonly startedAtMs: number
  private counters: RunnerAttemptResourceCounters
  private stopError: InvocationRuntimeStopError | undefined
  private proposalSequence = 0

  constructor(input: InvocationRuntimeResourceControllerInput) {
    this.cancellationRef = input.cancellationRef
    this.cancellationSignal = input.cancellationSignal
    this.cancellationReason = input.cancellationReason
    this.startedAtMs = Date.now()
    this.counters = { ...input.counters }
  }

  private currentCounters(): RunnerAttemptResourceCounters {
    const elapsed = Math.max(0, Math.floor(Date.now() - this.startedAtMs))
    return {
      ...this.counters,
      wallClockMs: this.counters.wallClockMs + elapsed,
    }
  }

  snapshot(): RunnerAttemptResourceCounters {
    return this.stopError
      ? { ...this.stopError.usage }
      : { ...this.currentCounters() }
  }

  terminalError(): InvocationRuntimeStopError | undefined {
    return this.stopError
  }

  private proposal(input: {
    readonly summary: string
    readonly metadata: TerminationEvidenceMetadata
  }): RunnerTerminationEvidenceProposal {
    this.proposalSequence += 1
    return {
      proposalId: `runner-stop:${this.cancellationRef}:${this.proposalSequence}`,
      kind: "diagnostic",
      summary: input.summary,
      metadata: { ...input.metadata },
    }
  }

  private stop(input: {
    readonly message: string
    readonly termination: InvocationRuntimeTermination
    readonly metadata: TerminationEvidenceMetadata
  }): never {
    if (!this.stopError) {
      this.stopError = new InvocationRuntimeStopError({
        message: input.message,
        termination: input.termination,
        usage: this.currentCounters(),
        evidenceProposals: [
          this.proposal({ summary: input.message, metadata: input.metadata }),
        ],
      })
    }
    throw this.stopError
  }

  private cancel(): never {
    const cancellation: RunnerCancellationStop = {
      kind: "attempt_cancelled",
      cancellationRef: this.cancellationRef,
      reason:
        this.cancellationReason()?.trim() ||
        `Invocation cancellation ${this.cancellationRef} was requested.`,
    }
    return this.stop({
      message: cancellation.reason,
      termination: { kind: "cancelled", cancellation },
      metadata: { cancellation },
    })
  }

  assertActive(): void {
    if (this.stopError) throw this.stopError
    if (this.cancellationSignal.aborted) this.cancel()
  }

  beginModelTurn(): number {
    this.assertActive()
    this.counters = {
      ...this.counters,
      modelTurns: this.counters.modelTurns + 1,
    }
    return this.counters.modelTurns
  }

  recordModelUsage(usage: RunnerModelUsage | undefined): void {
    this.assertActive()
    const next = modelTokensFromUsage(usage)
    this.counters = {
      ...this.counters,
      modelTokens: this.counters.modelTokens + next.modelTokens,
      inputTokens: this.counters.inputTokens + next.inputTokens,
      outputTokens: this.counters.outputTokens + next.outputTokens,
    }
  }

  beginToolCall(): void {
    this.assertActive()
    this.counters = {
      ...this.counters,
      toolCalls: this.counters.toolCalls + 1,
    }
  }

  providerTerminated(providerReason: string): never {
    this.assertActive()
    const stopReason: RunnerErrorStopReason = {
      kind: "provider_termination",
      reason: `Model provider terminated the Invocation with reason "${providerReason}".`,
      providerReason,
    }
    return this.stop({
      message: stopReason.reason,
      termination: { kind: "error", stopReason },
      metadata: { stopReason },
    })
  }
}

export function turnResourceController(input: {
  readonly attemptId: string
  readonly cancellationSignal: AbortSignal
  readonly cancellationReason: () => string | undefined
}): InvocationRuntimeResourceController {
  return new InvocationRuntimeResourceController({
    counters: NO_USAGE,
    cancellationRef: `cancellation:${input.attemptId}`,
    cancellationSignal: input.cancellationSignal,
    cancellationReason: input.cancellationReason,
  })
}

export function withInvocationRuntimeResourceState(input: {
  readonly output: SandboxRunOutput
  readonly controller: InvocationRuntimeResourceController
}): SandboxRunOutput {
  const terminal = input.controller.terminalError()
  if (!terminal) {
    return {
      ...input.output,
      resourceUsage: input.controller.snapshot(),
      evidenceProposals: input.output.evidenceProposals ?? [],
    }
  }
  return {
    ...input.output,
    status: "error",
    error: input.output.error ?? terminal.message,
    termination: terminal.termination,
    resourceUsage: terminal.usage,
    evidenceProposals: terminal.evidenceProposals,
  }
}

export function invocationRuntimeStopError(
  value: unknown,
): InvocationRuntimeStopError | undefined {
  if (!Predicate.isObject(value)) return undefined
  return value instanceof InvocationRuntimeStopError ? value : undefined
}
