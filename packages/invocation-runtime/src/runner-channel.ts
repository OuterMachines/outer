import {
  runnerAttachedFolder,
  runnerWorkspaceFiles,
} from "#runner-host/workspace-files"
import { RunnerHostStoppedAnswering } from "#runner-host/host-stopped-answering"
import { answerPlaceFile } from "#runner-host/place-files"
import { watchPlacePulse } from "#runner-host/place-pulse"
import { SESSION_LET_GO, sessionGoneOutput } from "#runner-host/session-gone"
import { createRunnerDirectories } from "#runner-host/runner-directories"
import { executionTaskFolderOf } from "@outer/gate/contracts/space-folders"
import {
  FITTED_STREAM_EVENT_STRING_CHARACTERS,
  fittedJson,
  streamEventJson,
} from "#runner-host/fitted-stream-event"
import {
  BOOTSTRAP_RUNNER_TRANSPORT_POLICY,
  decodeRunnerEnvelopeJson,
  encodeRunnerEnvelope,
  hostSaysStillWorking,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  makeRunnerCorrelatedOperationBudget,
  makeRunnerTransportAdmission,
  makeRunnerTransportDispatcher,
  MAX_RUNNER_TRANSPORT_QUEUED_FRAMES,
  type RunnerEnvelope,
  type RunnerError,
  type RunnerExecutorCompaction,
  type RunnerExecutorOpen,
  type RunnerExecutorSpare,
  type RunnerExecutorSteer,
  type RunnerExecutorTurn,
  RunnerWorkerSessionMethodSchema,
  RunnerWorkerSessionRequestMethodSchema,
  type RunnerHostRpcMethod,
  type RunnerHostRpcResponse,
  type RunnerHostRpcStreamEvent,
  type RunnerTurnRef,
  type RunnerLifecycleState,
  type RunnerSessionPackCall,
  type RunnerToolProgramHostResolution,
  type RunnerToolProgramHostResolutionAck,
  type RunnerToolProgramLifecycleFrame,
  type RunnerCorrelatedOperationBudget,
  type RunnerTransportReservation,
  type RunnerTransportDispatcher,
  isRunnerEnvelopeTooLarge,
  isRunnerTransportSaturated,
  type RunnerAttemptResourceCounters,
  type RunnerSessionConfiguration,
  type RunnerReadOnlyCommandResult,
  type RunnerWorkspaceFileAnswer,
  type RunnerWorkspaceFileOperation,
  runnerEnvelopeAttemptId,
  runnerFramePayload,
  runnerFinalOutputWithoutRepeats,
  runnerStreamEventCrossesToHost,
  runnerTransportPriority,
  TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION,
  TOOL_PROGRAM_HOST_RESOLUTION_ACK_SCHEMA_VERSION,
} from "@outer/invocation-runtime-protocol"
import { encodeFrame, makeFrameReader } from "@outer/process-environment/frame"
import type {
  ToolProgramHostResolutionConsumption,
  ToolProgramLifecycleObserverEvent,
} from "@outer/services/execution-surface"
import {
  decodeRunnerHostModelTransportEvent,
  decodeRunnerHostPlaceCallEvent,
  decodeRunnerRpcRequestPayload,
  decodeRunnerRpcResponseResult,
  modelTransportErrorFromRunnerError,
  type RunnerRpcRequestPayloadByMethod,
  type RunnerRpcResponseResultByMethod,
  type RunnerHostModelTransportEvent,
} from "@outer/services/sandbox/runner"
import {
  Deferred,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Queue,
  Result,
  Schema,
} from "effect"
import type { SandboxRunOutput, SandboxStreamEvent } from "./types/index.js"

type RunnerProtocolValue = Schema.Schema.Type<typeof Schema.Unknown>

export type RunnerReadOnlyCommand = Extract<
  RunnerWorkspaceFileOperation,
  { readonly action: "read_only_command" }
>

export type RunnerCommand =
  | { readonly kind: "open"; readonly open: RunnerExecutorOpen }
  | { readonly kind: "spare"; readonly spare: RunnerExecutorSpare }
  | { readonly kind: "turn"; readonly turn: RunnerExecutorTurn }
  | { readonly kind: "close"; readonly sessionId: string }
  | { readonly kind: "unhost"; readonly host: string }

export type RunnerSteerAnswer = "taken" | "refused" | "after_turn"

type WithoutSessionAddress<Answer> = Answer extends unknown
  ? Omit<Answer, "sessionId" | "requestId">
  : never

export type RunnerCompactAnswer =
  WithoutSessionAddress<RunnerExecutorCompaction>

export interface RunnerControlHandlers {
  readonly steer: (
    sessionId: string,
    steer: RunnerExecutorSteer,
  ) => Promise<RunnerSteerAnswer>
  readonly interrupt: (sessionId: string, reason: string) => Promise<void>
  readonly compact: (sessionId: string) => Promise<RunnerCompactAnswer>
  readonly stopCompacting: (sessionId: string) => Promise<void>
  readonly readOnlyCommand: (
    sessionId: string,
    request: RunnerReadOnlyCommand,
  ) => Promise<RunnerReadOnlyCommandResult>
}

type PendingRpcRequest = {
  method: RunnerHostRpcMethod
  turn: RunnerTurnRef | undefined
  sessionId?: string
  resolve: (value: RunnerProtocolValue) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout> | undefined
  lastWordAt: number | undefined
  nextStreamSequence: number
  cancellationRequested: boolean
  cancellationReason?: string
  abortSignal?: AbortSignal
  abortListener?: () => void
  onStreamEvent?: (event: RunnerHostModelTransportEvent) => void | Promise<void>
  onSetupWait?: (statement: string | null) => void
  transportReservation: RunnerTransportReservation
}

type PendingPackCall = {
  readonly resolve: (value: RunnerProtocolValue) => void
  readonly reject: (error: Error) => void
  readonly timeout: ReturnType<typeof setTimeout>
  readonly reservation: RunnerTransportReservation
}

type RunnerWriteEntry =
  | {
      type: "envelope"
      encoded: string
      attachment: Uint8Array | undefined
      transportReservation: RunnerTransportReservation
      resolve: () => void
      reject: (error: Error) => void
    }
  | { type: "shutdown" }

type RunnerQueueEntry<Value> =
  | {
      type: "value"
      value: Value
      transportReservation: RunnerTransportReservation
    }
  | { type: "close" }

type RunnerEnvelopeBody = RunnerEnvelope extends infer Envelope
  ? Envelope extends {
      readonly kind: RunnerEnvelope["kind"]
      readonly payload: unknown
    }
    ? Pick<Envelope, "kind" | "payload">
    : never
  : never

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const HOST_RPC_CANCELLATION_ACK_TIMEOUT_MS = 5_000
const PLACE_PULSE_STALE_MS = 10_000
const PLACE_QUIET_WAIT_MS = 15 * 60_000
const SESSION_PACK_TIMEOUT_MS = 60_000
const STEER_ACKNOWLEDGEMENT_BOUND_MS = 5_000

type RunnerExecutionSurface =
  RunnerSessionConfiguration["capabilities"]["executionSurfaceExecution"]

export type RunnerAttemptContext = {
  readonly taskId: string
  readonly attemptId: string
  readonly grantId: string
  readonly turn: RunnerTurnRef
  readonly executionSurfaceExecution?: RunnerExecutionSurface
}

type RunnerTurnPolicy = Pick<
  RunnerSessionConfiguration,
  "transportPolicy" | "heartbeat" | "runnerDirectories"
>

type RunnerSessionTurnSource = RunnerTurnPolicy & {
  readonly sessionId: string
  readonly taskId: string
  readonly executionSurfaceExecution?: RunnerExecutionSurface
  readonly taskFolder?: string | undefined
  readonly ownFiles?: string | undefined
}

function onDiskFolders(configuration: RunnerSessionConfiguration) {
  return executionTaskFolderOf(configuration.folderExecutionDirectory) ?? {}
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

type RunnerTurnBinding = {
  readonly sessionId: string
  readonly context: RunnerAttemptContext
  readonly dispatcher: RunnerTransportDispatcher
  readonly controller: AbortController
  readonly workspaceFiles: ReturnType<typeof runnerWorkspaceFiles>
  held: RunnerExecutorTurn | undefined
  reason?: string
  sequence: number
  state: RunnerLifecycleState
  readonly steering: Set<Promise<void>>
  fileQueue: Promise<void>
  finishing: boolean
}

function attemptContextFromTurn(input: {
  readonly session: RunnerSessionTurnSource
  readonly turn: RunnerExecutorTurn
}): RunnerAttemptContext {
  const turn = { attemptId: input.turn.attemptId, grantId: input.turn.grantId }
  const context = {
    taskId: input.session.taskId,
    attemptId: turn.attemptId,
    grantId: turn.grantId,
    turn,
  }
  return input.session.executionSurfaceExecution
    ? {
        ...context,
        executionSurfaceExecution: input.session.executionSurfaceExecution,
      }
    : context
}

function sameAttempt(
  context: RunnerAttemptContext,
  received: { readonly attemptId: string; readonly grantId: string },
) {
  return (
    received.attemptId === context.attemptId &&
    received.grantId === context.grantId
  )
}

function runnerToolProgramLifecycleFrame(input: {
  readonly context: RunnerAttemptContext
  readonly event: ToolProgramLifecycleObserverEvent
}): RunnerToolProgramLifecycleFrame {
  const executionSurface = input.context.executionSurfaceExecution
  const { event } = input
  if (
    event.owner.taskId !== input.context.taskId ||
    event.owner.attemptId !== input.context.attemptId ||
    event.owner.surfaceId !== executionSurface?.surfaceId ||
    event.manifestFingerprint !==
      executionSurface?.runtimeManifestFingerprint ||
    event.owner.runtimeManifestFingerprint !==
      executionSurface?.runtimeManifestFingerprint
  )
    throw new Error(
      "Tool Program lifecycle frame does not match the live turn's Attempt and runtime manifest.",
    )
  const { schemaVersion: _observerVersion, owner, ...observed } = event
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the observer discriminant and ownership checks above establish the exact lifecycle frame variant before the protocol-version normalization.
  return {
    ...observed,
    schemaVersion: TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION,
    owner,
  } as RunnerToolProgramLifecycleFrame
}

function hostWordAbout(envelope: RunnerEnvelope): string | undefined {
  switch (envelope.kind) {
    case "host.rpc.working":
    case "host.rpc.stream":
    case "executor.model.working":
    case "executor.model.stream":
      return envelope.payload.requestId
    default:
      return undefined
  }
}

function runnerChannelError(input: {
  code: RunnerError["code"]
  message: string
  details?: RunnerError["details"]
}): RunnerError {
  const error = {
    code: input.code,
    message: input.message,
    fatal: true,
    retryable: false,
  }
  return input.details ? { ...error, details: input.details } : error
}

export function runnerHostRpcFailure(
  method: RunnerHostRpcMethod,
  error: RunnerError,
): Error {
  if (method.startsWith("host.model_transport."))
    return modelTransportErrorFromRunnerError(error)
  return method === "host.harness_credential.read"
    ? new Error(error.message, { cause: error })
    : new Error(error.message)
}

let runnerEnvelopeSequence = 0

function runnerEnvelope(input: RunnerEnvelopeBody): RunnerEnvelope {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: RunnerEnvelopeBody preserves each discriminated kind/payload pair and the common protocol fields are added here.
  return {
    protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
    envelopeId: `runner:${++runnerEnvelopeSequence}`,
    sentAt: new Date().toISOString(),
    ...input,
  } as RunnerEnvelope
}

type RunnerProtocolWriteListener = (cause?: Error) => void

type RunnerProtocolWriteTarget = {
  readonly write: (payload: Uint8Array) => boolean
  readonly once: (
    event: "drain" | "error" | "close",
    listener: RunnerProtocolWriteListener,
  ) => void
  readonly off: (
    event: "drain" | "error" | "close",
    listener: RunnerProtocolWriteListener,
  ) => void
}

function writeEncodedEnvelope(
  output: RunnerProtocolWriteTarget,
  encoded: string,
  attachment: Uint8Array | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      output.off("drain", onDrain)
      output.off("error", onError)
      output.off("close", onClose)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onError = (cause?: Error) => {
      cleanup()
      reject(cause ?? new Error("Runner protocol write failed."))
    }
    const onClose = () => {
      cleanup()
      reject(new Error("Runner protocol output closed."))
    }
    output.once("drain", onDrain)
    output.once("error", onError)
    output.once("close", onClose)
    if (
      output.write(
        encodeFrame(
          runnerFramePayload(new TextEncoder().encode(encoded), attachment),
        ),
      )
    ) {
      cleanup()
      resolve()
    }
  })
}

function fileAnswerOnWire(answer: RunnerWorkspaceFileAnswer) {
  if (answer.kind !== "read") return { result: answer, attachment: undefined }
  const { bytes, ...result } = answer
  return { result, attachment: bytes }
}

function settlePendingRequest(pending: PendingRpcRequest) {
  clearTimeout(pending.timeout)
  pending.transportReservation.release()
  if (pending.abortSignal && pending.abortListener)
    pending.abortSignal.removeEventListener("abort", pending.abortListener)
}

function sandboxOutputToRunnerFinalOutput(input: {
  readonly context: RunnerAttemptContext
  readonly output: SandboxRunOutput
}): RunnerEnvelope {
  const output = input.output
  const shared = {
    protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
    attemptId: input.context.attemptId,
    grantId: input.context.grantId,
    completedAt: new Date().toISOString(),
    usage: output.resourceUsage ?? NO_USAGE,
    evidenceProposals: output.evidenceProposals ?? [],
  }
  const termination = output.termination
  if (termination?.kind === "cancelled")
    return runnerEnvelope({
      kind: "runner.final",
      payload: {
        ...shared,
        status: "cancelled",
        cancellation: termination.cancellation,
      },
    })
  if (termination?.kind === "continuation")
    return runnerEnvelope({
      kind: "runner.final",
      payload: {
        ...shared,
        status: "continuation",
        continuation: termination.continuation,
        output,
      },
    })
  if (
    output.status === "success" ||
    (output.status === "error" &&
      output.processorResult !== undefined &&
      termination === undefined)
  )
    return runnerEnvelope({
      kind: "runner.final",
      payload: {
        ...shared,
        status: "final",
        stopReason: { kind: "final_response", providerReason: "model_final" },
        output: runnerFinalOutputWithoutRepeats(output),
      },
    })
  return runnerEnvelope({
    kind: "runner.final",
    payload: {
      ...shared,
      status: "error",
      stopReason:
        termination?.kind === "error"
          ? termination.stopReason
          : {
              kind: "runtime_failure",
              reason: output.error || "Runner failed.",
            },
      error: runnerChannelError({
        code: "runner_failed",
        message: output.error || "Runner failed.",
        details: { output },
      }),
    },
  })
}

export type RunnerSessionToolProgramHostResolution = {
  readonly sessionId: string
  readonly resolution: RunnerToolProgramHostResolution
}

export interface RunnerTransportApi {
  readonly nextCommand: () => Promise<RunnerCommand | null>
  readonly handleControl: (handlers: RunnerControlHandlers) => void
  readonly receiveToolProgramHostResolution: () => Promise<RunnerSessionToolProgramHostResolution | null>
  readonly heartbeatIntervalMs: () => number | undefined
  readonly emitHeartbeat: (input: { heartbeatAt: string }) => Promise<void>
  readonly forSession: (sessionId: string) => RunnerChannelApi
}

export interface RunnerChannelApi {
  readonly sessionId: string
  readonly releaseTurn: () => void
  readonly callRuntimePack: (
    call: RunnerSessionPackCall,
  ) => Promise<RunnerProtocolValue>
  readonly emitOpened: (input: {
    readonly sessionId: string
    readonly digest: string
    readonly executorId: string
    readonly holds?: "one" | "many"
  }) => Promise<void>
  readonly emitClosed: () => Promise<void>
  readonly callHost: <Method extends RunnerHostRpcMethod>(
    method: Method,
    payload: RunnerRpcRequestPayloadByMethod[Method],
    options?: {
      readonly onStreamEvent?: (
        event: RunnerHostModelTransportEvent,
      ) => void | Promise<void>
      readonly onSetupWait?: (statement: string | null) => void
      readonly signal?: AbortSignal
      readonly outlivesTurn?: boolean
    },
  ) => Promise<RunnerRpcResponseResultByMethod[Method]>
  readonly emitStateChanged: () => Promise<void>
  readonly emitToolProgramLifecycle: (
    event: ToolProgramLifecycleObserverEvent,
  ) => Promise<void>
  readonly emitToolProgramHostResolutionAck: (input: {
    readonly resolution: RunnerToolProgramHostResolution
    readonly consumption: ToolProgramHostResolutionConsumption
  }) => Promise<void>
  readonly emitStreamEvent: (event: SandboxStreamEvent) => Promise<void>
  readonly emitFinalOutput: (output: SandboxRunOutput) => Promise<void>
  readonly cancellationSignal: () => AbortSignal
  readonly cancellationReason: () => string | undefined
}

export interface RunnerToolProgramHostResolutionBarrier {
  readonly pending: Set<Promise<void>>
  failure: Error | null
}

export function makeRunnerToolProgramHostResolutionBarrier(): RunnerToolProgramHostResolutionBarrier {
  return { pending: new Set(), failure: null }
}

export async function withRunnerToolProgramHostResolutionBarrier(
  barrier: RunnerToolProgramHostResolutionBarrier,
  operation: () => Promise<void>,
): Promise<void> {
  const pending = Promise.resolve().then(operation)
  barrier.pending.add(pending)
  try {
    await pending
  } catch (cause) {
    const error =
      cause instanceof Error
        ? cause
        : new Error("Tool Program host resolution failed.", { cause })
    barrier.failure ??= error
    throw error
  } finally {
    barrier.pending.delete(pending)
  }
}

export async function drainRunnerToolProgramHostResolutionBarrier(
  barrier: RunnerToolProgramHostResolutionBarrier,
): Promise<void> {
  while (barrier.pending.size > 0) await Promise.allSettled(barrier.pending)
  const failure = barrier.failure
  barrier.failure = null
  if (failure !== null) throw failure
}

const idleSignal = new AbortController().signal

export class RunnerChannelService extends EffectContext.Service<
  RunnerChannelService,
  RunnerChannelApi
>()("@outer/invocation-runtime/RunnerChannelService") {}

export class RunnerTransportService extends EffectContext.Service<
  RunnerTransportService,
  RunnerTransportApi
>()("@outer/invocation-runtime/RunnerTransportService") {
  static readonly layer = Layer.effect(
    this,
    Effect.map(
      Effect.acquireRelease(
        Effect.gen(function* () {
          const protocolInput = process.stdin
          const protocolOutput = process.stdout
          const commands = yield* Queue.unbounded<RunnerCommand | null>()
          const controls = yield* Deferred.make<RunnerControlHandlers>()
          const writeQueue = yield* Queue.bounded<RunnerWriteEntry>(
            MAX_RUNNER_TRANSPORT_QUEUED_FRAMES,
          )
          const resolutionQueue = yield* Queue.bounded<
            RunnerQueueEntry<RunnerSessionToolProgramHostResolution>
          >(MAX_RUNNER_TRANSPORT_QUEUED_FRAMES)
          const pendingRequests = new Map<string, PendingRpcRequest>()
          const pendingPacks = new Map<string, PendingPackCall>()
          let closed = false
          let inputFailed = false
          let transportPolicy = BOOTSTRAP_RUNNER_TRANSPORT_POLICY
          let heartbeatPolicy: RunnerSessionConfiguration["heartbeat"] | null =
            null
          const sessions = new Map<string, RunnerSessionTurnSource>()
          let transportAdmission = makeRunnerTransportAdmission(transportPolicy)
          const channelClosing = new AbortController()
          const sessionOperations = new Map<
            string,
            {
              readonly budget: RunnerCorrelatedOperationBudget
              readonly closed: AbortController
            }
          >()
          const frameReader = makeFrameReader({
            maxFrameBytes: transportPolicy.maxQueuedBytes.hostToRunner,
          })
          const frameText = new TextDecoder("utf-8", { fatal: true })
          let requestCounter = 0
          let quietWatch: ReturnType<typeof setInterval> | undefined
          let quietCheckedAt = 0
          const placePulse = watchPlacePulse(process.env)
          const turns = new Map<string, RunnerTurnBinding>()
          const sessionTurns = new Map<string, RunnerTurnBinding>()

          const liveTurn = (sessionId: string, operation: string) => {
            const binding = sessionTurns.get(sessionId)
            if (binding === undefined)
              throw new Error(
                `The executor has no live turn, so the worker cannot ${operation}.`,
              )
            return binding
          }

          const boundTurn = (attemptId: string, operation: string) => {
            const binding = turns.get(attemptId)
            if (binding === undefined)
              throw new Error(
                `Attempt ${attemptId} has no live turn in this worker, so it cannot ${operation}.`,
              )
            return binding
          }

          const unbindTurn = (binding: RunnerTurnBinding) => {
            if (turns.get(binding.context.attemptId) === binding)
              turns.delete(binding.context.attemptId)
            if (sessionTurns.get(binding.sessionId) === binding)
              sessionTurns.delete(binding.sessionId)
          }

          const adoptPolicy = (policy: RunnerTurnPolicy) => {
            if (heartbeatPolicy !== null) return
            const previous = transportAdmission
            transportPolicy = policy.transportPolicy
            heartbeatPolicy = policy.heartbeat
            transportAdmission = makeRunnerTransportAdmission(transportPolicy)
            previous.wake()
          }

          const bindTurn = async (
            sessionId: string,
            context: RunnerAttemptContext,
            policy: RunnerTurnPolicy &
              Pick<RunnerSessionTurnSource, "taskFolder" | "ownFiles">,
          ): Promise<RunnerTurnBinding> => {
            if (sessionTurns.has(sessionId) || turns.has(context.attemptId))
              throw new Error(
                "A turn arrived while another turn of its session is still live.",
              )
            adoptPolicy(policy)
            const runtimeManifestFingerprint =
              context.executionSurfaceExecution?.runtimeManifestFingerprint
            const directories = await createRunnerDirectories(
              policy.runnerDirectories,
            )
            const binding: RunnerTurnBinding = {
              sessionId,
              context,
              dispatcher: makeRunnerTransportDispatcher({
                turn: context.turn,
                policy: transportPolicy,
                ...(runtimeManifestFingerprint
                  ? { runtimeManifestFingerprint }
                  : {}),
              }),
              controller: new AbortController(),
              workspaceFiles: runnerWorkspaceFiles({
                root: directories.workspacePrimaryDir,
                taskFolder: policy.taskFolder,
                ownFiles: policy.ownFiles,
                attached: runnerAttachedFolder(
                  directories.workspaceProcessorDir,
                ),
              }),
              held: undefined,
              sequence: 0,
              state: "starting",
              steering: new Set(),
              fileQueue: Promise.resolve(),
              finishing: false,
            }
            turns.set(context.attemptId, binding)
            sessionTurns.set(sessionId, binding)
            return binding
          }

          const startHeldTurn = async (binding: RunnerTurnBinding) => {
            const turn = binding.held
            if (turn === undefined) return
            binding.held = undefined
            await Effect.runPromise(
              Queue.offer(commands, { kind: "turn", turn }),
            )
          }

          const reserveSessionOperation = (
            sessionId: string,
            signals: ReadonlyArray<AbortSignal | undefined>,
          ) => {
            if (closed) throw new Error("Runner channel is closed.")
            const held =
              sessionOperations.get(sessionId) ??
              (() => {
                const made = {
                  budget: makeRunnerCorrelatedOperationBudget(
                    () => transportPolicy.maxInFlightCorrelatedOperations,
                  ),
                  closed: new AbortController(),
                }
                sessionOperations.set(sessionId, made)
                return made
              })()
            return held.budget.reserve(
              AbortSignal.any([
                channelClosing.signal,
                held.closed.signal,
                ...signals.filter((signal) => signal !== undefined),
              ]),
            )
          }

          let admissionTail: Promise<void> | undefined

          const reserveEnvelope = (
            envelope: RunnerEnvelope,
            encodedBytes: number,
          ) => {
            const admission = transportAdmission
            return admission.reserveFrame({
              direction: "runnerToHost",
              encodedBytes,
              priority: runnerTransportPriority(envelope),
              kind: envelope.kind,
            })
          }

          const awaitReservation = async (
            envelope: RunnerEnvelope,
            encodedBytes: number,
          ): Promise<RunnerTransportReservation> => {
            while (true) {
              if (closed) throw new Error("Runner channel is closed.")
              const admission = transportAdmission
              try {
                return reserveEnvelope(envelope, encodedBytes)
              } catch (error) {
                if (!isRunnerTransportSaturated(error)) throw error
              }
              await admission.released()
            }
          }

          const admitEnvelope = (
            envelope: RunnerEnvelope,
            encodedBytes: number,
          ): Promise<RunnerTransportReservation> => {
            if (admissionTail === undefined) {
              try {
                return Promise.resolve(reserveEnvelope(envelope, encodedBytes))
              } catch (error) {
                if (!isRunnerTransportSaturated(error))
                  return Promise.reject(
                    error instanceof Error ? error : new Error(String(error)),
                  )
              }
            }
            const admitted = (admissionTail ?? Promise.resolve()).then(() =>
              awaitReservation(envelope, encodedBytes),
            )
            const tail = admitted.then(
              () => undefined,
              () => undefined,
            )
            admissionTail = tail
            void tail.then(() => {
              if (admissionTail === tail) admissionTail = undefined
            })
            return admitted
          }

          const enqueueEnvelope = async (
            envelope: RunnerEnvelope,
            attachment?: Uint8Array,
          ) => {
            const encoded = encodeRunnerEnvelope(envelope)
            const reservation = await admitEnvelope(
              envelope,
              Buffer.byteLength(encoded) +
                (attachment === undefined ? 0 : attachment.byteLength + 1),
            )
            try {
              const attemptId = runnerEnvelopeAttemptId(envelope)
              const decision =
                attemptId === undefined
                  ? undefined
                  : boundTurn(
                      attemptId,
                      `send ${envelope.kind}`,
                    ).dispatcher.dispatch({
                      envelope,
                      direction: "runnerToHost",
                    })
              if (decision?.disposition === "terminal_no_mutation") {
                reservation.release()
                return
              }
            } catch (error) {
              reservation.release()
              throw error instanceof Error ? error : new Error(String(error))
            }
            return queueEncoded(encoded, reservation, attachment)
          }

          const writeEnvelope = async (envelope: RunnerEnvelope) => {
            const encoded = encodeRunnerEnvelope(envelope)
            return queueEncoded(
              encoded,
              await admitEnvelope(envelope, Buffer.byteLength(encoded)),
            )
          }

          const queueEncoded = (
            encoded: string,
            reservation: RunnerTransportReservation,
            attachment?: Uint8Array,
          ) =>
            new Promise<void>((resolve, reject) => {
              if (closed) {
                reservation.release()
                reject(new Error("Runner channel is closed."))
                return
              }
              void Effect.runPromise(
                Queue.offer(writeQueue, {
                  type: "envelope",
                  encoded,
                  attachment,
                  transportReservation: reservation,
                  resolve,
                  reject,
                }),
              ).catch((error) => {
                reservation.release()
                reject(
                  error instanceof Error ? error : new Error(String(error)),
                )
              })
            })

          const emitTurnEvent = (
            sessionId: string,
            event: (
              binding: RunnerTurnBinding,
            ) => Extract<RunnerEnvelope, { kind: "runner.event" }>["payload"],
            operation: string,
          ) => {
            const binding = liveTurn(sessionId, operation)
            return enqueueEnvelope(
              runnerEnvelope({ kind: "runner.event", payload: event(binding) }),
            )
          }

          const handleResponse = (
            response:
              | RunnerHostRpcResponse
              | Extract<
                  RunnerEnvelope,
                  { kind: "executor.model.response" }
                >["payload"],
          ) => {
            const pending = pendingRequests.get(response.requestId)
            if (!pending) return
            pendingRequests.delete(response.requestId)
            settlePendingRequest(pending)
            if (pending.cancellationRequested) {
              pending.reject(
                new Error(
                  pending.cancellationReason ??
                    `Runner host RPC was cancelled for ${pending.method}.`,
                ),
              )
              return
            }
            if (!response.ok) {
              pending.reject(
                runnerHostRpcFailure(pending.method, response.error),
              )
              return
            }
            try {
              pending.resolve(
                decodeRunnerRpcResponseResult({
                  method: pending.method,
                  result: response.result,
                }),
              )
            } catch (error) {
              pending.reject(
                error instanceof Error ? error : new Error(String(error)),
              )
            }
          }

          const sendHostRpcCancel = (
            requestId: string,
            pending: PendingRpcRequest,
            reason: string,
          ) => {
            if (pending.sessionId !== undefined)
              return enqueueEnvelope(
                runnerEnvelope({
                  kind: "executor.model.cancel",
                  payload: { sessionId: pending.sessionId, requestId, reason },
                }),
              ).catch(() => undefined)
            if (pending.turn === undefined) return Promise.resolve()
            return enqueueEnvelope(
              runnerEnvelope({
                kind: "host.rpc.cancel",
                payload: {
                  protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
                  requestId,
                  turn: pending.turn,
                  reason,
                },
              }),
            )
          }

          const requestHostRpcCancellation = (
            requestId: string,
            reason: string,
          ) => {
            const pending = pendingRequests.get(requestId)
            if (!pending || pending.cancellationRequested) return
            pending.cancellationRequested = true
            pending.cancellationReason = reason
            clearTimeout(pending.timeout)
            pending.timeout = setTimeout(() => {
              pendingRequests.delete(requestId)
              settlePendingRequest(pending)
              pending.reject(
                new Error(
                  `Runner host RPC cancellation was not acknowledged for ${pending.method}.`,
                ),
              )
            }, HOST_RPC_CANCELLATION_ACK_TIMEOUT_MS)
            void sendHostRpcCancel(requestId, pending, reason).catch(
              (error) => {
                pendingRequests.delete(requestId)
                settlePendingRequest(pending)
                pending.reject(
                  error instanceof Error ? error : new Error(String(error)),
                )
              },
            )
          }

          const stillWorkingPolicy = () => {
            if (heartbeatPolicy === null)
              throw new Error(
                "The runner has no session policy yet, so it cannot wait on Outer.",
              )
            return heartbeatPolicy.stillWorking
          }

          const giveUpOnQuietRequest = (
            requestId: string,
            pending: PendingRpcRequest,
            quietMs: number,
          ) => {
            pendingRequests.delete(requestId)
            settlePendingRequest(pending)
            const stopped = new RunnerHostStoppedAnswering({
              method: pending.method,
              message: `Outer stopped answering this call: it said nothing about it for ${Math.round(quietMs / 1_000)} seconds.`,
            })
            void sendHostRpcCancel(requestId, pending, stopped.message).catch(
              () => undefined,
            )
            pending.reject(stopped)
          }

          const checkQuietRequests = () => {
            const { intervalMs, timeoutMs } = stillWorkingPolicy()
            const now = Date.now()
            const placeQuietMs = placePulse.quietForMs(now)
            const placeStalled =
              placeQuietMs !== undefined &&
              placeQuietMs >= PLACE_PULSE_STALE_MS &&
              placeQuietMs < PLACE_QUIET_WAIT_MS
            const runnerWasHeld =
              placeStalled || now - quietCheckedAt - intervalMs >= intervalMs
            quietCheckedAt = now
            let waiting = 0
            for (const [requestId, pending] of pendingRequests) {
              if (
                pending.lastWordAt === undefined ||
                pending.cancellationRequested
              )
                continue
              if (runnerWasHeld) pending.lastWordAt = now
              if (now - pending.lastWordAt < timeoutMs) {
                waiting += 1
                continue
              }
              giveUpOnQuietRequest(requestId, pending, now - pending.lastWordAt)
            }
            if (waiting > 0 || quietWatch === undefined) return
            clearInterval(quietWatch)
            quietWatch = undefined
          }

          const waitOnHostWord = (pending: PendingRpcRequest) => {
            pending.lastWordAt = Date.now()
            if (quietWatch !== undefined) return
            quietCheckedAt = pending.lastWordAt
            quietWatch = setInterval(
              checkQuietRequests,
              stillWorkingPolicy().intervalMs,
            )
            quietWatch.unref?.()
          }

          const noteHostWord = (envelope: RunnerEnvelope) => {
            const requestId = hostWordAbout(envelope)
            const pending =
              requestId === undefined
                ? undefined
                : pendingRequests.get(requestId)
            if (pending?.lastWordAt !== undefined)
              pending.lastWordAt = Date.now()
          }

          const handleStreamEvent = async (
            streamEvent: Pick<
              RunnerHostRpcStreamEvent,
              "requestId" | "sequence" | "event"
            >,
          ) => {
            const pending = pendingRequests.get(streamEvent.requestId)
            if (!pending) return
            const fail = (error: Error) => {
              pendingRequests.delete(streamEvent.requestId)
              settlePendingRequest(pending)
              pending.reject(error)
            }
            if (streamEvent.sequence !== pending.nextStreamSequence) {
              fail(
                new Error(
                  `Runner host RPC stream sequence mismatch for ${pending.method}: expected ${pending.nextStreamSequence}, received ${streamEvent.sequence}.`,
                ),
              )
              return
            }
            pending.nextStreamSequence += 1
            try {
              if (pending.method === "host.place.call") {
                pending.onSetupWait?.(
                  decodeRunnerHostPlaceCallEvent(streamEvent.event).statement,
                )
                return
              }
              if (pending.method !== "host.model_transport.open")
                throw new Error(
                  `Runner host RPC method ${pending.method} does not declare a streaming event schema.`,
                )
              await pending.onStreamEvent?.(
                decodeRunnerHostModelTransportEvent(streamEvent.event),
              )
            } catch (error) {
              fail(error instanceof Error ? error : new Error(String(error)))
            }
          }

          const queueValue = async <Value>(
            queue: Queue.Queue<RunnerQueueEntry<Value>>,
            envelope: RunnerEnvelope,
            value: Value,
            priority: "ordinary" | "critical",
          ) => {
            const transportReservation = transportAdmission.reserveFrame({
              direction: "hostToRunner",
              encodedBytes: new TextEncoder().encode(
                encodeRunnerEnvelope(envelope),
              ).byteLength,
              priority,
            })
            try {
              await Effect.runPromise(
                Queue.offer(queue, {
                  type: "value",
                  value,
                  transportReservation,
                }),
              )
            } catch (error) {
              transportReservation.release()
              throw error
            }
          }

          const handleEnvelope = async (
            envelope: RunnerEnvelope,
          ): Promise<void> => {
            switch (envelope.kind) {
              case "executor.open": {
                const source: RunnerSessionTurnSource = {
                  sessionId: envelope.payload.sessionId,
                  taskId: envelope.payload.configuration.session.taskId,
                  transportPolicy:
                    envelope.payload.configuration.transportPolicy,
                  heartbeat: envelope.payload.configuration.heartbeat,
                  runnerDirectories:
                    envelope.payload.configuration.runnerDirectories,
                  executionSurfaceExecution:
                    envelope.payload.configuration.capabilities
                      .executionSurfaceExecution,
                  ...onDiskFolders(envelope.payload.configuration),
                }
                sessions.set(source.sessionId, source)
                adoptPolicy(source)
                await Effect.runPromise(
                  Queue.offer(commands, {
                    kind: "open",
                    open: envelope.payload,
                  }),
                )
                return
              }
              case "executor.spare":
                await Effect.runPromise(
                  Queue.offer(commands, {
                    kind: "spare",
                    spare: envelope.payload,
                  }),
                )
                return
              case "executor.model.response":
                if (
                  pendingRequests.get(envelope.payload.requestId)?.sessionId ===
                  envelope.payload.sessionId
                )
                  handleResponse(envelope.payload)
                return
              case "executor.model.stream":
                if (
                  pendingRequests.get(envelope.payload.requestId)?.sessionId ===
                  envelope.payload.sessionId
                )
                  await handleStreamEvent(envelope.payload)
                return
              case "executor.model.working":
                return
              case "executor.close":
                for (const [id, pending] of pendingRequests) {
                  if (pending.sessionId !== envelope.payload.sessionId) continue
                  pendingRequests.delete(id)
                  settlePendingRequest(pending)
                  pending.reject(new Error("The executor worker closed."))
                }
                sessions.delete(envelope.payload.sessionId)
                await Effect.runPromise(
                  Queue.offer(commands, {
                    kind: "close",
                    sessionId: envelope.payload.sessionId,
                  }),
                )
                return
              case "executor.compact": {
                const { sessionId, requestId } = envelope.payload
                void Effect.runPromise(Deferred.await(controls))
                  .then((handlers) => handlers.compact(sessionId))
                  .catch(
                    (cause: unknown): RunnerCompactAnswer => ({
                      outcome: "failed",
                      reason:
                        cause instanceof Error && cause.message.length > 0
                          ? cause.message
                          : "The harness could not compact its session.",
                    }),
                  )
                  .then((answer) =>
                    enqueueEnvelope(
                      runnerEnvelope({
                        kind: "executor.compaction",
                        payload: { sessionId, requestId, ...answer },
                      }),
                    ),
                  )
                  .catch(() => undefined)
                return
              }
              case "executor.compact.stop": {
                const { sessionId } = envelope.payload
                void Effect.runPromise(Deferred.await(controls))
                  .then((handlers) => handlers.stopCompacting(sessionId))
                  .catch(() => undefined)
                return
              }
              case "place.file": {
                const requestId = envelope.payload.requestId
                void answerPlaceFile(envelope.payload.operation)
                  .then((result) =>
                    enqueueEnvelope(
                      runnerEnvelope({
                        kind: "place.filed",
                        payload: { requestId, ...result },
                      }),
                    ),
                  )
                  .catch(() => undefined)
                return
              }
              case "executor.unhost":
                await Effect.runPromise(
                  Queue.offer(commands, {
                    kind: "unhost",
                    host: envelope.payload.host,
                  }),
                )
                return
              case "executor.packed": {
                const pending = pendingPacks.get(envelope.payload.requestId)
                if (!pending) return
                pendingPacks.delete(envelope.payload.requestId)
                clearTimeout(pending.timeout)
                pending.reservation.release()
                if (envelope.payload.error !== undefined)
                  pending.reject(new Error(envelope.payload.error))
                else pending.resolve(envelope.payload.result)
                return
              }
              case "executor.turn": {
                const source = sessions.get(envelope.payload.sessionId)
                if (source === undefined) {
                  await writeEnvelope(
                    sandboxOutputToRunnerFinalOutput({
                      context: {
                        taskId: "",
                        attemptId: envelope.payload.attemptId,
                        grantId: envelope.payload.grantId,
                        turn: {
                          attemptId: envelope.payload.attemptId,
                          grantId: envelope.payload.grantId,
                        },
                      },
                      output: sessionGoneOutput(SESSION_LET_GO),
                    }),
                  )
                  return
                }
                const binding = await bindTurn(
                  source.sessionId,
                  attemptContextFromTurn({
                    session: source,
                    turn: envelope.payload,
                  }),
                  source,
                )
                binding.dispatcher.dispatch({
                  envelope,
                  direction: "hostToRunner",
                })
                binding.held = envelope.payload
                if (envelope.payload.heldForFiles !== true)
                  await startHeldTurn(binding)
                return
              }
              default:
                break
            }
            const refuseLateFileRequest = (
              request: Extract<RunnerEnvelope, { kind: "runner.file.request" }>,
            ) => {
              void writeEnvelope(
                runnerEnvelope({
                  kind: "runner.file.response",
                  payload: {
                    attemptId: request.payload.attemptId,
                    grantId: request.payload.grantId,
                    requestId: request.payload.requestId,
                    result: {
                      kind: "refused",
                      message:
                        "The Attempt ended before its named file transfer completed.",
                    },
                  },
                }),
              ).catch(() => undefined)
            }
            const attemptId = runnerEnvelopeAttemptId(envelope)
            const binding =
              attemptId === undefined ? undefined : turns.get(attemptId)
            if (binding === undefined) {
              if (envelope.kind === "runner.file.request")
                refuseLateFileRequest(envelope)
              return
            }
            const decision = binding.dispatcher.dispatch({
              envelope,
              direction: "hostToRunner",
            })
            if (decision.disposition === "terminal_no_mutation") {
              if (envelope.kind === "runner.file.request")
                refuseLateFileRequest(envelope)
              return
            }
            switch (envelope.kind) {
              case "executor.steer": {
                if (binding.finishing) return
                const steer = envelope.payload
                const acknowledged: Promise<void> = Effect.runPromise(
                  Deferred.await(controls),
                )
                  .then((handlers) => handlers.steer(binding.sessionId, steer))
                  .catch((): RunnerSteerAnswer => "refused")
                  .then((answer) =>
                    answer === "after_turn"
                      ? undefined
                      : enqueueEnvelope(
                          runnerEnvelope({
                            kind: "executor.steered",
                            payload: {
                              attemptId: binding.context.attemptId,
                              grantId: binding.context.grantId,
                              steerId: steer.steerId,
                              taken: answer === "taken",
                            },
                          }),
                        ),
                  )
                  .catch(() => undefined)
                  .finally(() => binding.steering.delete(acknowledged))
                binding.steering.add(acknowledged)
                return
              }
              case "executor.interrupt": {
                const reason = envelope.payload.reason
                binding.reason = reason
                void Effect.runPromise(Deferred.await(controls))
                  .then((handlers) =>
                    handlers.interrupt(binding.sessionId, reason),
                  )
                  .catch(() => undefined)
                  .then(() => binding.controller.abort(reason))
                  .then(() => startHeldTurn(binding))
                  .catch(() => undefined)
                return
              }
              case "host.rpc.response":
                handleResponse(envelope.payload)
                return
              case "host.rpc.cancelled": {
                const pending = pendingRequests.get(envelope.payload.requestId)
                if (!pending || !pending.cancellationRequested) return
                pendingRequests.delete(envelope.payload.requestId)
                settlePendingRequest(pending)
                pending.reject(
                  new Error(
                    pending.cancellationReason ??
                      `Runner host RPC was cancelled for ${pending.method}.`,
                  ),
                )
                return
              }
              case "host.rpc.stream":
                await handleStreamEvent(envelope.payload)
                return
              case "host.rpc.working":
                return
              case "host.tool_program.resolve": {
                const surface = binding.context.executionSurfaceExecution
                if (
                  !sameAttempt(binding.context, envelope.payload) ||
                  !surface ||
                  envelope.payload.owner.surfaceId !== surface.surfaceId ||
                  envelope.payload.manifestFingerprint !==
                    surface.runtimeManifestFingerprint ||
                  envelope.payload.owner.runtimeManifestFingerprint !==
                    surface.runtimeManifestFingerprint
                )
                  throw new Error(
                    "Host Tool Program resolution does not match the live execution-surface manifest.",
                  )
                await queueValue(
                  resolutionQueue,
                  envelope,
                  {
                    sessionId: binding.sessionId,
                    resolution: envelope.payload,
                  },
                  "critical",
                )
                return
              }
              case "runner.file.request": {
                const operation = envelope.payload.operation
                const answer = (answered: RunnerWorkspaceFileAnswer) => {
                  const { result, attachment } = fileAnswerOnWire(answered)
                  return enqueueEnvelope(
                    runnerEnvelope({
                      kind: "runner.file.response",
                      payload: {
                        attemptId: binding.context.attemptId,
                        grantId: binding.context.grantId,
                        requestId: envelope.payload.requestId,
                        result,
                      },
                    }),
                    attachment,
                  )
                }
                if (binding.finishing) {
                  void answer({
                    kind: "refused",
                    message:
                      "The Attempt ended before its named file transfer completed.",
                  }).catch(() => undefined)
                  return
                }
                if (operation.action === "start_turn") {
                  binding.fileQueue = binding.fileQueue
                    .then(async () => {
                      await startHeldTurn(binding)
                      await answer({ kind: "started" })
                    })
                    .catch(() => undefined)
                  return
                }
                if (operation.action !== "read_only_command") {
                  binding.fileQueue = binding.fileQueue
                    .then(async () => {
                      const answered = await Effect.runPromise(
                        binding.workspaceFiles.transfer(operation),
                      ).catch(
                        (cause): RunnerWorkspaceFileAnswer => ({
                          kind: "refused",
                          message:
                            cause instanceof Error && cause.message.length > 0
                              ? cause.message
                              : "The file transfer could not complete in this Task's place.",
                        }),
                      )
                      await answer(answered)
                    })
                    .catch(() => undefined)
                  return
                }
                void Effect.runPromise(Deferred.await(controls))
                  .then((handlers) =>
                    handlers.readOnlyCommand(binding.sessionId, operation),
                  )
                  .catch(
                    (cause): RunnerReadOnlyCommandResult => ({
                      kind: "refused",
                      message: `The command could not run in this Task's virtual sandbox: ${cause instanceof Error ? cause.message : String(cause)}`,
                    }),
                  )
                  .then(answer)
                  .catch(() => undefined)
                return
              }
              default:
                throw new Error(
                  `Unexpected host envelope kind: ${envelope.kind}.`,
                )
            }
          }

          let inboundDispatch = Promise.resolve()

          const failInput = (error: RunnerProtocolValue) => {
            if (inputFailed) return
            inputFailed = true
            protocolInput.pause()
            const typedError =
              error instanceof Error ? error : new Error(String(error))
            for (const pending of pendingRequests.values()) {
              settlePendingRequest(pending)
              pending.reject(typedError)
            }
            pendingRequests.clear()
            for (const pending of pendingPacks.values()) {
              clearTimeout(pending.timeout)
              pending.reservation.release()
              pending.reject(typedError)
            }
            pendingPacks.clear()
            for (const binding of turns.values()) {
              binding.controller.abort(typedError.message)
              binding.dispatcher.close()
              void Effect.runPromise(binding.workspaceFiles.release)
            }
            void Effect.runPromise(Queue.offer(commands, null))
          }

          const onData = (data: Buffer | string) => {
            if (inputFailed) return
            try {
              const frames = Result.getOrThrow(
                frameReader.push(
                  Predicate.isString(data)
                    ? new TextEncoder().encode(data)
                    : data,
                ),
              )
              for (const received of frames) {
                const frame = frameText.decode(received.payload).trim()
                if (!frame) continue
                const envelope = decodeRunnerEnvelopeJson(frame)
                noteHostWord(envelope)
                const transportReservation = transportAdmission.reserveFrame({
                  direction: "hostToRunner",
                  encodedBytes: received.payload.byteLength,
                  priority: runnerTransportPriority(envelope),
                })
                inboundDispatch = inboundDispatch
                  .then(() => handleEnvelope(envelope))
                  .catch(failInput)
                  .finally(() => transportReservation.release())
              }
            } catch (error) {
              failInput(error)
            }
          }
          const onEnd = () => failInput(new Error("Runner host input ended."))

          protocolInput.on("data", onData)
          protocolInput.on("error", failInput)
          protocolInput.on("end", onEnd)
          protocolInput.on("close", onEnd)
          protocolInput.resume()

          const writerPromise = (async () => {
            while (true) {
              const next = await Effect.runPromise(Queue.take(writeQueue))
              if (next.type === "shutdown") break
              try {
                await writeEncodedEnvelope(
                  protocolOutput,
                  next.encoded,
                  next.attachment,
                )
                next.resolve()
              } catch (error) {
                const typedError =
                  error instanceof Error ? error : new Error(String(error))
                next.reject(typedError)
                throw typedError
              } finally {
                next.transportReservation.release()
              }
            }
          })().catch(async (error) => {
            closed = true
            channelClosing.abort("Runner channel is closed.")
            transportAdmission.wake()
            failInput(error)
            const abandoned = await Effect.runPromise(Queue.clear(writeQueue))
            for (const entry of abandoned) {
              if (entry.type !== "envelope") continue
              entry.transportReservation.release()
              entry.reject(
                error instanceof Error ? error : new Error(String(error)),
              )
            }
          })

          const takeQueued = async <Value>(
            queue: Queue.Queue<RunnerQueueEntry<Value>>,
          ) => {
            const next = await Effect.runPromise(Queue.take(queue))
            if (next.type !== "value") return null
            next.transportReservation.release()
            return next.value
          }

          const emitHeartbeat = async (input: {
            readonly heartbeatAt: string
          }) => {
            await Promise.all(
              [...turns.values()].map((binding) =>
                enqueueEnvelope(
                  runnerEnvelope({
                    kind: "runner.event",
                    payload: {
                      type: "runner.heartbeat",
                      attemptId: binding.context.attemptId,
                      grantId: binding.context.grantId,
                      sequence: ++binding.sequence,
                      at: input.heartbeatAt,
                      state: binding.state,
                    },
                  }),
                ),
              ),
            )
          }

          const forSession = (sessionId: string): RunnerChannelApi => {
            const assistantItemIds = new Set<string>()
            return RunnerChannelService.of({
              sessionId,
              releaseTurn: () => {
                const binding = sessionTurns.get(sessionId)
                if (binding === undefined) return
                unbindTurn(binding)
                void Effect.runPromise(binding.workspaceFiles.release)
                binding.controller.abort("The turn ended.")
                binding.dispatcher.close()
                for (const [requestId, pending] of pendingRequests) {
                  if (pending.turn !== binding.context.turn) continue
                  pendingRequests.delete(requestId)
                  settlePendingRequest(pending)
                  pending.reject(new Error("The turn ended."))
                }
              },
              callRuntimePack: async (call) => {
                const requestId = call.requestId
                if (pendingPacks.has(requestId))
                  throw new Error("A runtime-pack call reused its request id.")
                const reservation = await reserveSessionOperation(sessionId, [])
                return await new Promise((resolve, reject) => {
                  if (pendingPacks.has(requestId)) {
                    reservation.release()
                    reject(
                      new Error("A runtime-pack call reused its request id."),
                    )
                    return
                  }
                  const timeout = setTimeout(() => {
                    pendingPacks.delete(requestId)
                    reservation.release()
                    reject(new Error("A runtime-pack call timed out."))
                  }, SESSION_PACK_TIMEOUT_MS)
                  pendingPacks.set(requestId, {
                    resolve,
                    reject,
                    timeout,
                    reservation,
                  })
                  void enqueueEnvelope(
                    runnerEnvelope({ kind: "executor.pack", payload: call }),
                  ).catch((error) => {
                    pendingPacks.delete(requestId)
                    clearTimeout(timeout)
                    reservation.release()
                    reject(error)
                  })
                })
              },
              emitOpened: (payload) =>
                enqueueEnvelope(
                  runnerEnvelope({
                    kind: "executor.opened",
                    payload: { ...payload, processId: process.pid },
                  }),
                ),
              emitClosed: () => {
                assistantItemIds.clear()
                sessions.delete(sessionId)
                sessionOperations
                  .get(sessionId)
                  ?.closed.abort("The executor session closed.")
                sessionOperations.delete(sessionId)
                return enqueueEnvelope(
                  runnerEnvelope({
                    kind: "executor.closed",
                    payload: { sessionId },
                  }),
                )
              },
              callHost: async <Method extends RunnerHostRpcMethod>(
                method: Method,
                payload: RunnerRpcRequestPayloadByMethod[Method],
                options?: {
                  readonly onStreamEvent?: (
                    event: RunnerHostModelTransportEvent,
                  ) => void | Promise<void>
                  readonly onSetupWait?: (statement: string | null) => void
                  readonly signal?: AbortSignal
                  readonly outlivesTurn?: boolean
                },
              ) => {
                const outlivesTurn =
                  options?.outlivesTurn === true &&
                  Schema.is(RunnerWorkerSessionRequestMethodSchema)(method)
                if (outlivesTurn)
                  liveTurn(sessionId, `call ${method} on the host`)
                const workerSession =
                  outlivesTurn ||
                  Schema.is(RunnerWorkerSessionMethodSchema)(method)
                const binding = workerSession
                  ? undefined
                  : liveTurn(sessionId, `call ${method} on the host`)
                const modelSessionId =
                  workerSession && sessions.has(sessionId)
                    ? sessionId
                    : undefined
                if (workerSession && modelSessionId === undefined)
                  throw new Error("The executor worker has no open session.")
                const id = `${Date.now().toString(36)}_${++requestCounter}`
                const decodedPayload = decodeRunnerRpcRequestPayload({
                  method,
                  payload,
                })
                if (options?.signal?.aborted)
                  throw new Error(
                    `Runner host RPC was cancelled for ${method}.`,
                  )
                const transportReservation = await reserveSessionOperation(
                  sessionId,
                  [options?.signal, binding?.controller.signal],
                ).catch((cause: unknown) => {
                  throw options?.signal?.aborted === true
                    ? new Error(`Runner host RPC was cancelled for ${method}.`)
                    : cause
                })
                if (
                  options?.signal?.aborted === true ||
                  binding?.controller.signal.aborted === true
                ) {
                  transportReservation.release()
                  throw new Error(
                    options?.signal?.aborted === true
                      ? `Runner host RPC was cancelled for ${method}.`
                      : "The turn ended.",
                  )
                }
                return await new Promise<
                  RunnerRpcResponseResultByMethod[Method]
                >((resolve, reject) => {
                  const waitsOnHostWord = hostSaysStillWorking(method)
                  const pending: PendingRpcRequest = {
                    method,
                    turn: binding?.context.turn,
                    ...(modelSessionId === undefined
                      ? {}
                      : { sessionId: modelSessionId }),
                    /* oxlint-disable typescript-eslint/no-unsafe-type-assertion -- SAFETY: handleResponse decodes with the pending method's schema before invoking this resolver; the map stores that method/result pair together. */
                    resolve: (value) =>
                      resolve(value as RunnerRpcResponseResultByMethod[Method]),
                    /* oxlint-enable typescript-eslint/no-unsafe-type-assertion */
                    reject,
                    timeout: waitsOnHostWord
                      ? undefined
                      : setTimeout(
                          () =>
                            requestHostRpcCancellation(
                              id,
                              `Runner host RPC timed out for ${method}.`,
                            ),
                          DEFAULT_REQUEST_TIMEOUT_MS,
                        ),
                    lastWordAt: undefined,
                    nextStreamSequence: 0,
                    cancellationRequested: false,
                    transportReservation,
                  }
                  if (options?.signal) pending.abortSignal = options.signal
                  if (options?.onStreamEvent)
                    pending.onStreamEvent = options.onStreamEvent
                  if (options?.onSetupWait)
                    pending.onSetupWait = options.onSetupWait
                  pendingRequests.set(id, pending)
                  void enqueueEnvelope(
                    modelSessionId !== undefined &&
                      Schema.is(RunnerWorkerSessionRequestMethodSchema)(method)
                      ? runnerEnvelope({
                          kind: "executor.model.request",
                          payload: {
                            sessionId: modelSessionId,
                            requestId: id,
                            method,
                            payload: decodedPayload,
                          },
                        })
                      : runnerEnvelope({
                          kind: "host.rpc.request",
                          payload: {
                            protocolVersion:
                              INVOCATION_RUNTIME_PROTOCOL_VERSION,
                            requestId: id,
                            turn: liveTurn(
                              sessionId,
                              `call ${method} on the host`,
                            ).context.turn,
                            method,
                            payload: decodedPayload,
                            ...(waitsOnHostWord
                              ? {}
                              : { timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS }),
                          },
                        }),
                  )
                    .then(() => {
                      if (!pendingRequests.has(id)) return
                      if (waitsOnHostWord) waitOnHostWord(pending)
                      if (!options?.signal) return
                      pending.abortListener = () =>
                        requestHostRpcCancellation(
                          id,
                          `Runner host RPC was cancelled for ${method}.`,
                        )
                      options.signal.addEventListener(
                        "abort",
                        pending.abortListener,
                        { once: true },
                      )
                      if (options.signal.aborted) pending.abortListener()
                    })
                    .catch((error) => {
                      pendingRequests.delete(id)
                      settlePendingRequest(pending)
                      reject(
                        error instanceof Error
                          ? error
                          : new Error(String(error)),
                      )
                    })
                })
              },
              emitStateChanged: () =>
                emitTurnEvent(
                  sessionId,
                  (binding) => {
                    binding.state = "running"
                    return {
                      type: "runner.state",
                      state: binding.state,
                      attemptId: binding.context.attemptId,
                      grantId: binding.context.grantId,
                      sequence: ++binding.sequence,
                      at: new Date().toISOString(),
                    }
                  },
                  "emit a lifecycle state",
                ),
              emitToolProgramLifecycle: (event) =>
                emitTurnEvent(
                  sessionId,
                  (binding) => ({
                    type: "runner.tool_program.lifecycle",
                    attemptId: binding.context.attemptId,
                    grantId: binding.context.grantId,
                    sequence: ++binding.sequence,
                    at: event.occurredAt,
                    frame: runnerToolProgramLifecycleFrame({
                      context: binding.context,
                      event,
                    }),
                  }),
                  "emit a Tool Program lifecycle frame",
                ),
              emitToolProgramHostResolutionAck: ({
                resolution,
                consumption,
              }) => {
                const binding = liveTurn(
                  sessionId,
                  "acknowledge a Tool Program host resolution",
                )
                if (!sameAttempt(binding.context, resolution))
                  throw new Error(
                    "A Tool Program resolution acknowledgement addressed another Attempt.",
                  )
                const payload: RunnerToolProgramHostResolutionAck = {
                  attemptId: binding.context.attemptId,
                  grantId: binding.context.grantId,
                  schemaVersion:
                    TOOL_PROGRAM_HOST_RESOLUTION_ACK_SCHEMA_VERSION,
                  owner: resolution.owner,
                  manifestFingerprint: resolution.manifestFingerprint,
                  executionId: resolution.command.executionId,
                  resolutionId: consumption.resolutionId,
                  status: consumption.status,
                  ...(consumption.status === "consumed"
                    ? { consumedAt: consumption.consumedAt }
                    : { diagnostic: consumption.diagnostic }),
                }
                return enqueueEnvelope(
                  runnerEnvelope({
                    kind: "runner.tool_program.resolution_ack",
                    payload,
                  }),
                )
              },
              emitStreamEvent: async (event) => {
                if (Predicate.hasProperty(event, "type")) {
                  if (event.type === "item.started") {
                    const itemId =
                      Predicate.hasProperty(event, "itemID") &&
                      Predicate.isString(event.itemID)
                        ? event.itemID
                        : undefined
                    if (itemId !== undefined) {
                      if (
                        Predicate.hasProperty(event, "role") &&
                        event.role === "assistant"
                      ) {
                        assistantItemIds.add(itemId)
                        if (assistantItemIds.size > 256) {
                          const oldest = assistantItemIds.values().next().value
                          if (oldest !== undefined)
                            assistantItemIds.delete(oldest)
                        }
                      } else {
                        assistantItemIds.delete(itemId)
                      }
                    }
                  } else if (
                    event.type === "part.block.completed" ||
                    (event.type === "part.completed" &&
                      Predicate.hasProperty(event, "final") &&
                      Predicate.hasProperty(event.final, "type") &&
                      event.final.type === "text")
                  ) {
                    const itemId =
                      Predicate.hasProperty(event, "itemID") &&
                      Predicate.isString(event.itemID)
                        ? event.itemID
                        : undefined
                    if (itemId === undefined || !assistantItemIds.has(itemId))
                      return
                  }
                }
                if (!runnerStreamEventCrossesToHost(event)) return
                const emit = (streamed: SandboxStreamEvent | Schema.Json) =>
                  emitTurnEvent(
                    sessionId,
                    (binding) => ({
                      type: "runner.stream",
                      attemptId: binding.context.attemptId,
                      grantId: binding.context.grantId,
                      sequence: ++binding.sequence,
                      at: new Date().toISOString(),
                      event: streamed,
                    }),
                    "emit a stream event",
                  )
                let refusal: unknown
                try {
                  return await emit(event)
                } catch (error) {
                  if (!isRunnerEnvelopeTooLarge(error)) throw error
                  refusal = error
                }
                const json = streamEventJson(event)
                if (Option.isNone(json)) throw refusal
                for (const keep of FITTED_STREAM_EVENT_STRING_CHARACTERS) {
                  try {
                    return await emit(fittedJson(json.value, keep))
                  } catch (error) {
                    if (!isRunnerEnvelopeTooLarge(error)) throw error
                    refusal = error
                  }
                }
                throw refusal
              },
              emitFinalOutput: async (output) => {
                const binding = liveTurn(sessionId, "emit final output")
                binding.finishing = true
                await Effect.runPromise(
                  Effect.promise(() => Promise.all(binding.steering)).pipe(
                    Effect.timeoutOption(STEER_ACKNOWLEDGEMENT_BOUND_MS),
                  ),
                )
                return enqueueEnvelope(
                  sandboxOutputToRunnerFinalOutput({
                    context: binding.context,
                    output,
                  }),
                )
              },
              cancellationSignal: () =>
                sessionTurns.get(sessionId)?.controller.signal ?? idleSignal,
              cancellationReason: () => sessionTurns.get(sessionId)?.reason,
            })
          }

          return {
            service: RunnerTransportService.of({
              nextCommand: () => Effect.runPromise(Queue.take(commands)),
              handleControl: (handlers) => {
                Effect.runSync(Deferred.succeed(controls, handlers))
              },
              receiveToolProgramHostResolution: () =>
                takeQueued(resolutionQueue),
              heartbeatIntervalMs: () => heartbeatPolicy?.intervalMs,
              emitHeartbeat,
              forSession,
            }),
            cleanup: async () => {
              closed = true
              channelClosing.abort("Runner channel is shutting down.")
              clearInterval(quietWatch)
              transportAdmission.wake()
              for (const binding of turns.values())
                binding.controller.abort("Runner channel is shutting down.")
              protocolInput.off("data", onData)
              protocolInput.off("error", failInput)
              protocolInput.off("end", onEnd)
              protocolInput.off("close", onEnd)
              protocolInput.pause()
              await inboundDispatch.catch(() => undefined)
              for (const pending of pendingRequests.values()) {
                settlePendingRequest(pending)
                pending.reject(new Error("Runner channel is shutting down."))
              }
              pendingRequests.clear()
              for (const pending of pendingPacks.values()) {
                pending.reject(new Error("Runner channel is shutting down."))
              }
              pendingPacks.clear()
              for (const binding of turns.values()) {
                binding.dispatcher.close()
                await Effect.runPromise(binding.workspaceFiles.release).catch(
                  () => undefined,
                )
              }
              for (const entry of await Effect.runPromise(
                Queue.clear(resolutionQueue),
              ))
                if (entry.type === "value") entry.transportReservation.release()
              await Effect.runPromise(
                Queue.offer(writeQueue, { type: "shutdown" }),
              ).catch(() => undefined)
              await Effect.runPromise(
                Queue.offer(resolutionQueue, { type: "close" }),
              ).catch(() => undefined)
              await writerPromise
            },
          }
        }),
        (state) => Effect.promise(() => state.cleanup()),
      ),
      (state) => state.service,
    ),
  )
}
