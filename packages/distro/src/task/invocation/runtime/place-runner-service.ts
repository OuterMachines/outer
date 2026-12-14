import {
  closeLiveCall,
  openLiveCall,
} from "#outer/task/invocation/runtime/live-call"
import {
  hostSaysStillWorking,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  RUNNER_FILE_CHUNK_BYTES,
  type RunnerWorkspaceFileOperation,
  type RunnerWorkspaceFileAnswer,
  type RunnerWorkspaceFileResult,
  makeRunnerTransportAdmission,
  makeRunnerTransportDispatcher,
  type ReceivedRunnerEnvelope,
  type RunnerEnvelope,
  type RunnerError,
  type RunnerEvent,
  type RunnerFinalOutput,
  type RunnerHostRpcRequest,
  type RunnerHostRpcStreamEvent,
  type RunnerExecutorSteer,
  type RunnerExecutorTurn,
  type RunnerExecutorTurnInput,
  type RunnerSessionConfiguration,
  type RunnerTurnRef,
  type RunnerToolProgramHostResolution,
  type RunnerToolProgramHostResolutionAck,
  type RunnerToolProgramLifecycleFrame,
  type RunnerTransportAdmission,
  type RunnerTransportDispatcher,
  type RunnerTransportReservation,
  RunnerTransportResourceExhaustedError,
  encodeRunnerEnvelope,
  runnerEnvelopeCeilingBytes,
  runnerEnvelopeTooLarge,
  TOOL_PROGRAM_HOST_RESOLUTION_SCHEMA_VERSION,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  decodeRunnerRpcRequest,
  decodeRunnerRpcResponseResult,
  type RunnerRpcResponseResultByMethod,
  type RunnerChannel as ProviderRunnerChannel,
} from "@outer/services/sandbox"
import {
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
  Types,
} from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { turnInputForModel } from "#outer/task/invocation/runtime/model-bound-text"
import { base64OfBytes } from "#outer/shared/base64"
import { repairedCharactersOf } from "#outer/execution-host/runner-text-repair"
import * as Crypto from "@outer/utils/crypto"

export const RUNNER_STARTUP_TIMEOUT_MS = 30_000

export const runnerStartDeadlineMissed = () =>
  runnerProtocolError({
    code: "heartbeat_timeout",
    message:
      "Runner did not reach ready or running before its startup deadline.",
    fatal: true,
    retryable: true,
  })

export const missedRunnerStartDeadline = (error: RunnerError) =>
  error.code === "heartbeat_timeout" && error.retryable

type PlaceRunnerResult = RunnerFinalOutput

export interface RunnerHostRpcStreamEmitter {
  readonly emit: (
    event: RunnerHostRpcStreamEvent["event"],
  ) => Effect.Effect<void, RunnerError>
}

type RunnerHostRpcResult =
  RunnerRpcResponseResultByMethod[keyof RunnerRpcResponseResultByMethod]

export interface RunnerToolProgramHostControl {
  readonly resolvePause: (input: {
    readonly owner: RunnerToolProgramLifecycleFrame["owner"]
    readonly command: RunnerToolProgramHostResolution["command"]
  }) => Effect.Effect<RunnerToolProgramHostResolutionAck, RunnerError>
}

type RunnerTurnPolicy = Pick<
  RunnerSessionConfiguration,
  "transportPolicy" | "heartbeat"
> & {
  readonly taskId: string
  readonly executionSurfaceExecution: RunnerSessionConfiguration["capabilities"]["executionSurfaceExecution"]
  readonly liveCall: boolean
  readonly takesSteers: boolean
}

type PlaceRunnerRunInput = {
  readonly channel: ProviderRunnerChannel
  readonly onEvent?: (event: RunnerEvent) => Effect.Effect<void, RunnerError>
  readonly onHostRpcRequest?: (
    request: RunnerHostRpcRequest,
    stream: RunnerHostRpcStreamEmitter,
  ) => Effect.Effect<RunnerHostRpcResult, RunnerError>
  readonly onToolProgramHostControl?: (
    control: RunnerToolProgramHostControl,
  ) => Effect.Effect<void, RunnerError>
  readonly onTextRepaired?: (characters: number) => Effect.Effect<void>
}

type RunnerChannel = ProviderRunnerChannel

type RunnerSteerDelivery = "sent" | "unavailable" | "after_turn"

type RunnerSteer = {
  readonly attemptId: string
  readonly steerId: string
  readonly guidance: string
  readonly byPerson: boolean
  readonly backgroundNotice?: boolean
  readonly wakeForegroundCommand?: boolean
  readonly inputRefs?: ReadonlyArray<string>
  readonly messageFiles?: ReadonlyArray<{
    readonly path: string
    readonly mediaType: string
    readonly name: string
  }>
  readonly taken: Effect.Effect<void>
  readonly refused: Effect.Effect<void>
  readonly untaken: Effect.Effect<void>
}

type PendingRunnerSteer = {
  readonly outcome: Deferred.Deferred<boolean>
  readonly taken: Effect.Effect<void>
  readonly refused: Effect.Effect<void>
  readonly untaken: Effect.Effect<void>
}

type RunnerSteers = {
  readonly pending: Map<string, PendingRunnerSteer>
  readonly fallbacks: Array<Fiber.Fiber<void>>
  interrupted: boolean
}

type ActiveRunner = {
  ready: boolean
  readonly file: (
    operation: RunnerWorkspaceFileOperation,
  ) => Effect.Effect<RunnerWorkspaceFileAnswer, Error>
  readonly steers: RunnerSteers
  readonly takesSteers: boolean
  readonly sendSteer: (steer: RunnerSteer) => Effect.Effect<boolean>
  readonly interrupt: (reason: string) => Effect.Effect<boolean>
  readonly toolResultRecorded: Set<Deferred.Deferred<void>>
}

type RunnerRead = { readonly final: RunnerFinalOutput | undefined }

const activeRunners = new Map<string, ActiveRunner>()

const runnerWaiters = new Map<string, Deferred.Deferred<void>>()

function waiterOf(attemptId: string) {
  const known = runnerWaiters.get(attemptId)
  if (known !== undefined) return known
  const waiter = Deferred.makeUnsafe<void>()
  runnerWaiters.set(attemptId, waiter)
  return waiter
}

export function runnerReady(attemptId: string): Effect.Effect<void> {
  return Effect.suspend(() =>
    activeRunners.get(attemptId)?.ready === true
      ? Effect.void
      : Deferred.await(waiterOf(attemptId)),
  )
}

export function forgetRunnerWait(attemptId: string): Effect.Effect<void> {
  return Effect.gen(function* () {
    const waiter = runnerWaiters.get(attemptId)
    runnerWaiters.delete(attemptId)
    if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined)
  })
}

export class RunnerPlaceInactiveError extends Data.TaggedError(
  "RunnerPlaceInactiveError",
)<{
  readonly message: string
}> {}

function activeFilePort(attemptId: string) {
  return Effect.gen(function* () {
    const active = activeRunners.get(attemptId)
    if (active === undefined)
      return yield* Effect.fail(
        new RunnerPlaceInactiveError({
          message: "The Task's folder copy is not held by an active place.",
        }),
      )
    if (!active.ready)
      return yield* Effect.fail(
        new RunnerPlaceInactiveError({
          message:
            "The Attempt's runner has not started its turn, so no file can pass through it yet.",
        }),
      )
    return active.file
  })
}

export type RunnerFilePage = {
  readonly bytes: Uint8Array
  readonly sizeBytes: number
  readonly revision: string
}

export function readRunnerFilePages(input: {
  readonly attemptId: string
  readonly path: string
}) {
  return Effect.gen(function* () {
    const request = yield* activeFilePort(input.attemptId)
    const page = (offset: number) =>
      request({ action: "read", path: input.path, offset }).pipe(
        Effect.flatMap((result) =>
          result.kind !== "read"
            ? Effect.fail(
                new Error(
                  result.kind === "refused"
                    ? result.message
                    : "The place did not return the named file.",
                ),
              )
            : result.offset !== offset
              ? Effect.fail(
                  new Error(
                    "The named file changed while its bytes were being sent.",
                  ),
                )
              : Effect.succeed({
                  bytes: result.bytes,
                  sizeBytes: result.sizeBytes,
                  revision: result.revision,
                }),
        ),
      )
    const first = yield* page(0)
    return { first, page }
  })
}

export type RunnerFileSource = {
  readonly path: string
  readonly sizeBytes: number
  readonly sha256?: string
  readonly chunks: Stream.Stream<Uint8Array, Error>
}

function fileAnswerOf(
  result: RunnerWorkspaceFileResult,
  attachment: Uint8Array | undefined,
): Effect.Effect<RunnerWorkspaceFileAnswer, Error> {
  if (result.kind !== "read")
    return attachment === undefined
      ? Effect.succeed(result)
      : Effect.fail(
          new Error("The place sent bytes with an answer that holds none."),
        )
  return attachment?.byteLength === result.byteLength
    ? Effect.succeed({ ...result, bytes: attachment })
    : Effect.fail(
        new Error("The place's file page did not carry the bytes it named."),
      )
}

type RunnerTurnStart = {
  readonly input: RunnerExecutorTurnInput
  readonly following: ReadonlyArray<RunnerFileSource>
  readonly compactFirst?: true
}

type RunnerFilePort = (
  operation: RunnerWorkspaceFileOperation,
) => Effect.Effect<RunnerWorkspaceFileAnswer, Error>

function writeThrough<E, R>(
  request: RunnerFilePort,
  input: {
    readonly transferId: string
    readonly path: string
    readonly sizeBytes: number
    readonly sha256?: string | undefined
    readonly chunks: Stream.Stream<Uint8Array, E, R>
  },
) {
  return Effect.gen(function* () {
    const transferId = input.transferId
    let offset = 0
    const send = (bytes: Uint8Array) =>
      Effect.gen(function* () {
        const nextOffset = offset + bytes.length
        const result = yield* request({
          action: "write",
          path: input.path,
          transferId,
          offset,
          sizeBytes: input.sizeBytes,
          ...(offset === 0 && input.sha256 !== undefined
            ? { sha256: input.sha256 }
            : {}),
          data: base64OfBytes(bytes),
        })
        if (
          result.kind === "written" &&
          offset === 0 &&
          input.sha256 !== undefined &&
          result.complete &&
          result.nextOffset === input.sizeBytes
        ) {
          offset = input.sizeBytes
          return false
        }
        if (
          result.kind !== "written" ||
          result.nextOffset !== nextOffset ||
          result.complete !== (nextOffset === input.sizeBytes)
        )
          return yield* Effect.fail(
            new Error(
              result.kind === "refused"
                ? result.message
                : "The place did not finish writing the message file.",
            ),
          )
        offset = nextOffset
        return !result.complete
      })
    if (input.sizeBytes === 0) {
      yield* send(new Uint8Array(0))
      return yield* Effect.void
    }
    yield* Stream.runForEachWhile(input.chunks, (chunk) =>
      Effect.gen(function* () {
        for (let at = 0; at < chunk.byteLength; at += RUNNER_FILE_CHUNK_BYTES)
          if (!(yield* send(chunk.subarray(at, at + RUNNER_FILE_CHUNK_BYTES))))
            return false
        return true
      }),
    )
    if (offset !== input.sizeBytes)
      return yield* Effect.fail(
        new Error("The message file's bytes ended before its length."),
      )
    return yield* Effect.void
  })
}

export function writeRunnerFile(input: {
  readonly attemptId: string
  readonly path: string
  readonly bytes: Uint8Array
}) {
  return writeRunnerFileFrom({
    attemptId: input.attemptId,
    path: input.path,
    sizeBytes: input.bytes.byteLength,
    chunks: Stream.succeed(input.bytes),
  })
}

export function writeRunnerFileFrom<E, R>(input: {
  readonly attemptId: string
  readonly path: string
  readonly sizeBytes: number
  readonly sha256?: string
  readonly chunks: Stream.Stream<Uint8Array, E, R>
}) {
  return Effect.gen(function* () {
    const request = yield* activeFilePort(input.attemptId)
    return yield* writeThrough(request, {
      ...input,
      transferId: yield* (yield* Crypto.Crypto).randomUUIDv4,
    })
  })
}

function placeFollowingFiles(input: {
  readonly request: RunnerFilePort
  readonly attemptId: string
  readonly following: ReadonlyArray<RunnerFileSource>
}) {
  return Effect.gen(function* () {
    for (const [index, file] of input.following.entries())
      yield* writeThrough(input.request, {
        ...file,
        transferId: `following:${input.attemptId}:${String(index)}`,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A file the Attempt's first turn names could not be sent into its place, so the turn starts without it.",
            {
              attemptId: input.attemptId,
              path: file.path,
              cause: cause.message,
            },
          ),
        ),
      )
    const started = yield* input.request({ action: "start_turn" })
    if (started.kind !== "started")
      return yield* Effect.fail(
        new Error(
          started.kind === "refused"
            ? started.message
            : "The place did not start the Attempt's turn.",
        ),
      )
    return yield* Effect.void
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The Attempt's place did not take the start of its turn after its files.",
        { attemptId: input.attemptId, cause: cause.message },
      ),
    ),
  )
}

export function runnerReadOnlyCommand(attemptId: string) {
  return Effect.sync(() => {
    const active = activeRunners.get(attemptId)
    return active === undefined
      ? Option.none()
      : Option.some(
          (input: { readonly command: string; readonly cwd: string }) =>
            active
              .file({
                action: "read_only_command",
                command: input.command,
                cwd: input.cwd,
              })
              .pipe(
                Effect.flatMap((result) =>
                  result.kind === "ran"
                    ? Effect.succeed(result)
                    : Effect.fail(
                        new Error(
                          result.kind === "refused"
                            ? result.message
                            : "The place did not run the command.",
                        ),
                      ),
                ),
              ),
        )
  })
}

export function runnerActive(attemptId: string): Effect.Effect<boolean> {
  return Effect.sync(() => activeRunners.has(attemptId))
}

export function runnerTakesSteers(attemptId: string): Effect.Effect<boolean> {
  return Effect.sync(() => activeRunners.get(attemptId)?.takesSteers === true)
}

export function runnerSteerSent(
  attemptId: string,
  steerId: string,
): Effect.Effect<boolean> {
  return Effect.sync(
    () => activeRunners.get(attemptId)?.steers.pending.has(steerId) === true,
  )
}

export function steerActiveRunner(
  input: RunnerSteer,
): Effect.Effect<RunnerSteerDelivery> {
  return Effect.gen(function* () {
    const active = activeRunners.get(input.attemptId)
    if (active === undefined) return "after_turn"
    if (!active.ready || !active.takesSteers) return "unavailable"
    if (active.steers.pending.has(input.steerId)) return "sent"
    const pendingSteer: PendingRunnerSteer = {
      outcome: Deferred.makeUnsafe<boolean>(),
      taken: input.taken,
      refused: input.refused,
      untaken: input.untaken,
    }
    active.steers.pending.set(input.steerId, pendingSteer)
    const sent = yield* active.sendSteer(input).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          if (
            active.steers.pending.get(input.steerId) === pendingSteer &&
            !Deferred.isDoneUnsafe(pendingSteer.outcome)
          )
            active.steers.pending.delete(input.steerId)
        }),
      ),
    )
    if (sent) return "sent"
    if (
      active.steers.pending.get(input.steerId) === pendingSteer &&
      !Deferred.isDoneUnsafe(pendingSteer.outcome)
    )
      active.steers.pending.delete(input.steerId)
    return "unavailable"
  })
}

export function takenRunnerSteers(
  attemptId: string,
): Effect.Effect<ReadonlyArray<string>> {
  return Effect.gen(function* () {
    const active = activeRunners.get(attemptId)
    if (active === undefined) return []
    const taken: Array<string> = []
    for (const [steerId, steer] of active.steers.pending)
      if (
        Deferred.isDoneUnsafe(steer.outcome) &&
        (yield* Deferred.await(steer.outcome))
      )
        taken.push(steerId)
    return taken
  })
}

export function interruptActiveRunner(input: {
  readonly attemptId: string
  readonly reason: string
}): Effect.Effect<boolean> {
  return Effect.suspend(() => {
    const active = activeRunners.get(input.attemptId)
    return active === undefined
      ? Effect.succeed(false)
      : active.interrupt(input.reason)
  })
}

export function nextRunnerToolResult(
  attemptId: string,
): Effect.Effect<Effect.Effect<void>> {
  return Effect.sync(() => {
    const active = activeRunners.get(attemptId)
    if (active === undefined) return Effect.void
    const recorded = Deferred.makeUnsafe<void>()
    active.toolResultRecorded.add(recorded)
    return Deferred.await(recorded)
  })
}

const MODEL_CALLS_HELD_AT_MOST = Duration.seconds(30)
const PLACE_QUIET_MS = 15_000
const PLACE_AWAY_WAIT = Duration.minutes(16)
export const placeWaitedFor = (
  channel: Pick<RunnerChannel, "placeQuietForMs">,
) =>
  (channel.placeQuietForMs ?? Effect.succeed(0)).pipe(
    Effect.map(
      (quietMs) =>
        quietMs >= PLACE_QUIET_MS &&
        quietMs < Duration.toMillis(PLACE_AWAY_WAIT),
    ),
  )
const PLACE_QUIET_STATEMENT =
  "Its place stopped answering, so this turn waits for it and goes on when the place answers again, for up to 15 minutes."

const modelCallsHeld = new Map<string, Deferred.Deferred<void>>()

export function holdModelCallsUntilStopped(
  attemptId: string,
): Effect.Effect<Effect.Effect<void>> {
  return Effect.sync(() => {
    const held = modelCallsHeld.get(attemptId) ?? Deferred.makeUnsafe<void>()
    modelCallsHeld.set(attemptId, held)
    return Effect.suspend(() => {
      if (modelCallsHeld.get(attemptId) === held)
        modelCallsHeld.delete(attemptId)
      return Deferred.succeed(held, undefined)
    }).pipe(Effect.asVoid)
  })
}

export function modelCallsHeldUntilStopped(
  attemptId: string,
): Effect.Effect<void> {
  return Effect.suspend(() => {
    const held = modelCallsHeld.get(attemptId)
    return held === undefined
      ? Effect.void
      : Deferred.await(held).pipe(
          Effect.timeoutOption(MODEL_CALLS_HELD_AT_MOST),
          Effect.asVoid,
        )
  })
}

function announceToolResultRecorded(waiting: Set<Deferred.Deferred<void>>) {
  return Effect.gen(function* () {
    const recorded = [...waiting]
    waiting.clear()
    for (const waiter of recorded) yield* Deferred.succeed(waiter, undefined)
  })
}

function recordsToolResult(request: RunnerHostRpcRequest) {
  return (
    request.method === "host.tool_intent.record" &&
    Predicate.hasProperty(request.payload, "phase") &&
    request.payload.phase === "result"
  )
}

function runnerSteerPayload(
  turn: { readonly attemptId: string; readonly grantId: string },
  steer: RunnerSteer,
): RunnerExecutorSteer {
  const payload: Types.Mutable<RunnerExecutorSteer> = {
    attemptId: turn.attemptId,
    grantId: turn.grantId,
    steerId: steer.steerId,
    text: redactCredentialTextForModel(steer.guidance),
    byPerson: steer.byPerson,
  }
  if (steer.backgroundNotice === true) payload.backgroundNotice = true
  if (steer.wakeForegroundCommand === true) payload.wakeForegroundCommand = true
  if (steer.messageFiles !== undefined && steer.messageFiles.length > 0)
    payload.files = steer.messageFiles
  if (steer.inputRefs !== undefined) payload.inputRefs = steer.inputRefs
  return payload
}

function settleRunnerSteer(input: {
  readonly steers: RunnerSteers
  readonly steerId: string
  readonly taken: boolean
}) {
  return Effect.gen(function* () {
    const steer = input.steers.pending.get(input.steerId)
    if (steer === undefined) return yield* Effect.void
    if (!(yield* Deferred.succeed(steer.outcome, input.taken)))
      return yield* Effect.void
    if (input.taken) return yield* steer.taken
    input.steers.fallbacks.push(yield* Effect.forkChild(steer.refused))
    return yield* Effect.void
  })
}

type RunnerLifecycleServiceApi = {
  readonly run: (input: {
    readonly sessionId: string
    readonly turn: RunnerTurnRef
    readonly input: Effect.Effect<RunnerTurnStart, RunnerError>
    readonly unshown: Effect.Effect<void>
    readonly policy: RunnerTurnPolicy
    readonly channel: RunnerChannel
    readonly onEvent?: PlaceRunnerRunInput["onEvent"]
    readonly onHostRpcRequest?: PlaceRunnerRunInput["onHostRpcRequest"]
    readonly onToolProgramHostControl?: PlaceRunnerRunInput["onToolProgramHostControl"]
    readonly onTextRepaired?: PlaceRunnerRunInput["onTextRepaired"]
    readonly onPlaceQuiet?: (statement: string | null) => Effect.Effect<void>
  }) => Effect.Effect<PlaceRunnerResult, RunnerError>
}

export class RunnerLifecycleService extends EffectContext.Service<
  RunnerLifecycleService,
  RunnerLifecycleServiceApi
>()("@outer/RunnerLifecycleService") {}

type PendingToolProgramHostResolution = {
  readonly resolution: RunnerToolProgramHostResolution
  readonly acknowledgement: Deferred.Deferred<
    RunnerToolProgramHostResolutionAck,
    RunnerError
  >
  readonly transportReservation: RunnerTransportReservation
}

type PendingHostRpcOperation = {
  readonly cancellation: Deferred.Deferred<void>
  readonly completed: Deferred.Deferred<void>
  readonly transportReservation: RunnerTransportReservation
  readonly contextPlaceCall: boolean
}

const isContextPlaceCall = (request: RunnerHostRpcRequest) =>
  request.method === "host.place.call" &&
  typeof request.payload === "object" &&
  request.payload !== null &&
  "context" in request.payload &&
  request.payload.context === true

function transportCapacityError(cause: unknown): RunnerError {
  return runnerProtocolError({
    code: "resource_exhausted",
    message: messageFromUnknown(cause),
    fatal: true,
    retryable: false,
  })
}

type RunnerEnvelopeBody<Envelope> = Envelope extends RunnerEnvelope
  ? Pick<Envelope, "kind" | "payload">
  : never

function runnerEnvelope(
  input: RunnerEnvelopeBody<RunnerEnvelope>,
): RunnerEnvelope {
  return {
    protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
    envelopeId: `runner-envelope:${crypto.randomUUID()}`,
    sentAt: new Date().toISOString(),
    ...input,
  }
}

function hostRpcResponseEnvelope(input: {
  readonly request: RunnerHostRpcRequest
  readonly result: RunnerHostRpcResult
}): RunnerEnvelope {
  const result = decodeRunnerRpcResponseResult({
    method: input.request.method,
    result: input.result,
  })
  return runnerEnvelope({
    kind: "host.rpc.response",
    payload: {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      requestId: input.request.requestId,
      turn: input.request.turn,
      ok: true,
      result,
    },
  })
}

function hostRpcErrorResponseEnvelope(input: {
  readonly request: RunnerHostRpcRequest
  readonly error: RunnerError
}): RunnerEnvelope {
  return runnerEnvelope({
    kind: "host.rpc.response",
    payload: {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      requestId: input.request.requestId,
      turn: input.request.turn,
      ok: false,
      error: input.error,
    },
  })
}

function hostRpcCancellationAckEnvelope(input: {
  readonly requestId: string
  readonly turn: RunnerHostRpcRequest["turn"]
  readonly status: "cancelled" | "already_terminal"
}): RunnerEnvelope {
  return runnerEnvelope({
    kind: "host.rpc.cancelled",
    payload: {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      requestId: input.requestId,
      turn: input.turn,
      status: input.status,
    },
  })
}

function hostRpcStreamEnvelope(input: {
  readonly request: RunnerHostRpcRequest
  readonly sequence: number
  readonly event: RunnerHostRpcStreamEvent["event"]
}): RunnerEnvelope {
  return runnerEnvelope({
    kind: "host.rpc.stream",
    payload: {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      requestId: input.request.requestId,
      turn: input.request.turn,
      sequence: input.sequence,
      event: input.event,
    },
  })
}

function hostRpcWorkingEnvelope(request: RunnerHostRpcRequest): RunnerEnvelope {
  return runnerEnvelope({
    kind: "host.rpc.working",
    payload: {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      requestId: request.requestId,
      turn: request.turn,
    },
  })
}

function canonicalProtocolValue(value: unknown): Schema.Json {
  const decoded = Schema.decodeUnknownSync(Schema.Json)(value)
  if (Array.isArray(decoded)) return decoded.map(canonicalProtocolValue)
  if (!Predicate.isObject(decoded)) return decoded
  return Object.fromEntries(
    Object.entries(decoded)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalProtocolValue(entry)]),
  )
}

function sameProtocolValue<Value>(left: Value, right: Value): boolean {
  return (
    JSON.stringify(canonicalProtocolValue(left)) ===
    JSON.stringify(canonicalProtocolValue(right))
  )
}

type RunnerAttemptAddress = {
  readonly attemptId: string
  readonly grantId: string
}

function attemptAddressIssue(input: {
  readonly expected: RunnerAttemptAddress
  readonly received: RunnerAttemptAddress
  readonly kind: string
}): string | undefined {
  return input.expected.attemptId !== input.received.attemptId ||
    input.expected.grantId !== input.received.grantId
    ? `${input.kind} does not match the initialized Attempt and grant.`
    : undefined
}

function finalUsageIssue(final: RunnerFinalOutput): string | undefined {
  const usage = final.usage
  for (const value of [
    usage.modelTurns,
    usage.modelProviderAttempts ?? 0,
    usage.modelTokens,
    usage.inputTokens,
    usage.outputTokens,
    usage.toolCalls,
    usage.wallClockMs,
  ])
    if (!Number.isSafeInteger(value) || value < 0)
      return "runner.final usage must be non-negative safe integers."
  return usage.inputTokens + usage.outputTokens > usage.modelTokens
    ? "runner.final input/output token usage exceeds total model-token usage."
    : undefined
}

function inboundEnvelopeBindingIssue(input: {
  readonly turn: RunnerTurnRef
  readonly policy: RunnerTurnPolicy
  readonly envelope: RunnerEnvelope
}): string | undefined {
  const expected = input.turn
  switch (input.envelope.kind) {
    case "runner.event": {
      const addressIssue = attemptAddressIssue({
        expected,
        received: input.envelope.payload,
        kind: input.envelope.kind,
      })
      if (addressIssue) return addressIssue
      if (input.envelope.payload.type === "runner.tool_program.lifecycle") {
        const surface = input.policy.executionSurfaceExecution
        const frame = input.envelope.payload.frame
        return !surface ||
          frame.owner.surfaceId !== surface.surfaceId ||
          !surface.runtimeManifestFingerprint ||
          frame.manifestFingerprint !== surface.runtimeManifestFingerprint ||
          frame.owner.runtimeManifestFingerprint !==
            surface.runtimeManifestFingerprint
          ? "runner.tool_program.lifecycle does not match the initialized execution-surface manifest."
          : undefined
      }
      return undefined
    }
    case "runner.tool_program.resolution_ack": {
      const addressIssue = attemptAddressIssue({
        expected,
        received: input.envelope.payload,
        kind: input.envelope.kind,
      })
      if (addressIssue) return addressIssue
      const surface = input.policy.executionSurfaceExecution
      const acknowledgement = input.envelope.payload
      return !surface ||
        acknowledgement.owner.surfaceId !== surface.surfaceId ||
        !surface.runtimeManifestFingerprint ||
        acknowledgement.manifestFingerprint !==
          surface.runtimeManifestFingerprint ||
        acknowledgement.owner.runtimeManifestFingerprint !==
          surface.runtimeManifestFingerprint
        ? "runner.tool_program.resolution_ack does not match the initialized execution-surface manifest."
        : undefined
    }
    case "host.rpc.request":
    case "host.rpc.cancel":
      return attemptAddressIssue({
        expected,
        received: input.envelope.payload.turn,
        kind: input.envelope.kind,
      })
    case "runner.final": {
      const addressIssue = attemptAddressIssue({
        expected,
        received: input.envelope.payload,
        kind: input.envelope.kind,
      })
      return addressIssue ?? finalUsageIssue(input.envelope.payload)
    }
    default:
      return undefined
  }
}

export const runnerLifecycleServiceLive = Layer.effect(
  RunnerLifecycleService,
  Effect.gen(function* () {
    const sendEnvelope = (input: {
      readonly channel: RunnerChannel
      readonly dispatcher: RunnerTransportDispatcher
      readonly envelope: RunnerEnvelope
    }) =>
      Effect.suspend(() => {
        let decision: ReturnType<RunnerTransportDispatcher["dispatch"]>
        try {
          decision = input.dispatcher.dispatch({
            envelope: input.envelope,
            direction: "hostToRunner",
          })
        } catch (error) {
          return Effect.fail(
            error instanceof RunnerTransportResourceExhaustedError
              ? transportCapacityError(error)
              : runnerProtocolError({
                  code: "invalid_envelope",
                  message: messageFromUnknown(error),
                  fatal: true,
                  retryable: false,
                }),
          )
        }
        return decision.disposition === "terminal_no_mutation"
          ? Effect.succeed(false)
          : input.channel.send(input.envelope).pipe(
              Effect.as(true),
              Effect.onExit((exit) =>
                Exit.isFailure(exit)
                  ? Effect.sync(() => input.dispatcher.abandon(input.envelope))
                  : Effect.void,
              ),
            )
      })

    const sayStillWorking = (input: {
      readonly channel: RunnerChannel
      readonly dispatcher: RunnerTransportDispatcher
      readonly request: RunnerHostRpcRequest
      readonly every: Duration.Duration
    }): Effect.Effect<never> =>
      Effect.sleep(input.every).pipe(
        Effect.andThen(
          sendEnvelope({
            channel: input.channel,
            dispatcher: input.dispatcher,
            envelope: hostRpcWorkingEnvelope(input.request),
          }).pipe(Effect.ignore),
        ),
        Effect.forever,
      )

    const respondToHostRpc = (input: {
      readonly channel: RunnerChannel
      readonly dispatcher: RunnerTransportDispatcher
      readonly request: RunnerHostRpcRequest
      readonly onHostRpcRequest?: PlaceRunnerRunInput["onHostRpcRequest"]
      readonly ceilingBytes: number
    }): Effect.Effect<void, RunnerError> =>
      Effect.gen(function* () {
        let response: RunnerEnvelope
        if (input.onHostRpcRequest) {
          let nextStreamSequence = 0
          const stream: RunnerHostRpcStreamEmitter = {
            emit: (event) => {
              if (
                input.request.method !== "host.model_transport.open" &&
                input.request.method !== "host.place.call"
              )
                return Effect.fail(
                  runnerProtocolError({
                    code: "invalid_host_response",
                    message: `Host RPC method ${input.request.method} does not declare a streaming event schema.`,
                    fatal: true,
                    retryable: false,
                  }),
                )
              const sequence = nextStreamSequence
              nextStreamSequence += 1
              return sendEnvelope({
                channel: input.channel,
                dispatcher: input.dispatcher,
                envelope: hostRpcStreamEnvelope({
                  request: input.request,
                  sequence,
                  event,
                }),
              })
            },
          }
          response = yield* input.onHostRpcRequest(input.request, stream).pipe(
            Effect.flatMap((result) =>
              Effect.try({
                try: () =>
                  hostRpcResponseEnvelope({
                    request: input.request,
                    result,
                  }),
                catch: (error) =>
                  runnerProtocolError({
                    code: "invalid_host_response",
                    message: `Invalid host RPC response payload for ${input.request.method}: ${messageFromUnknown(error)}`,
                    fatal: true,
                    retryable: false,
                  }),
              }),
            ),
            Effect.catch((error: RunnerError) =>
              Effect.succeed(
                hostRpcErrorResponseEnvelope({
                  request: input.request,
                  error,
                }),
              ),
            ),
          )
        } else {
          response = hostRpcErrorResponseEnvelope({
            request: input.request,
            error: runnerProtocolError({
              code: "host_rpc_failed",
              message: `No host RPC handler is registered for ${input.request.method}.`,
              fatal: false,
              retryable: false,
            }),
          })
        }
        const encodedBytes = Buffer.byteLength(encodeRunnerEnvelope(response))
        yield* sendEnvelope({
          channel: input.channel,
          dispatcher: input.dispatcher,
          envelope:
            encodedBytes <= input.ceilingBytes
              ? response
              : hostRpcErrorResponseEnvelope({
                  request: input.request,
                  error: runnerProtocolError({
                    code: "host_rpc_failed",
                    message: `The result of ${input.request.method} could not be sent to the sandbox. ${
                      runnerEnvelopeTooLarge({
                        kind: response.kind,
                        encodedBytes,
                        ceilingBytes: input.ceilingBytes,
                      }).message
                    }`,
                    fatal: false,
                    retryable: false,
                  }),
                }),
        })
      })

    const validateHostRpcRequestPayload = (
      request: RunnerHostRpcRequest,
    ): Effect.Effect<RunnerHostRpcRequest, RunnerError> =>
      Effect.try({
        try: () => decodeRunnerRpcRequest(request),
        catch: (error) =>
          runnerProtocolError({
            code: "invalid_envelope",
            message: `Invalid host RPC request payload for ${request.method}: ${messageFromUnknown(error)}`,
            fatal: true,
            retryable: false,
          }),
      })

    type ReadFinalInput = {
      readonly turn: RunnerTurnRef
      readonly policy: RunnerTurnPolicy
      readonly channel: RunnerChannel
      readonly heartbeatTimeoutMs: number
      readonly startupDeadlineMs: number | null
      readonly startupTimeoutMs: number
      readonly onEvent?: PlaceRunnerRunInput["onEvent"]
      readonly onHostRpcRequest?: PlaceRunnerRunInput["onHostRpcRequest"]
      readonly onTextRepaired?: PlaceRunnerRunInput["onTextRepaired"]
      readonly onPlaceQuiet?: (statement: string | null) => Effect.Effect<void>
      readonly pendingHostRpcResponses: Set<Deferred.Deferred<void>>
      readonly toolResultRecorded: Set<Deferred.Deferred<void>>
      readonly pendingResponseCancellations: Set<Deferred.Deferred<void>>
      readonly pendingHostRpcOperations: Map<string, PendingHostRpcOperation>
      readonly pendingToolProgramHostResolutions: Map<
        string,
        PendingToolProgramHostResolution
      >
      readonly transportAdmission: RunnerTransportAdmission
      readonly dispatcher: RunnerTransportDispatcher
      readonly steers: RunnerSteers
      readonly onFinal: Effect.Effect<void>
      readonly fileRequests: Map<
        string,
        Deferred.Deferred<RunnerWorkspaceFileAnswer, Error>
      >
    }

    type RunnerLiveness = {
      waitingSinceMs: number | null
      startupDeadlineMs: number | null
    }

    const awaitStartup = (
      input: ReadFinalInput,
      liveness: RunnerLiveness,
      startupDeadlineMs: number,
    ): Effect.Effect<ReceivedRunnerEnvelope, RunnerError> =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const receiveTimeoutMs = Math.max(1, startupDeadlineMs - nowMs)
        const next = yield* input.channel.receive.pipe(
          Effect.map(
            (value) =>
              ({
                type: "received",
                value,
              }) as const,
          ),
          Effect.catch((error: RunnerError) =>
            Effect.succeed({
              type: "receive_error" as const,
              error,
            }),
          ),
          Effect.race(
            Effect.sleep(Duration.millis(receiveTimeoutMs)).pipe(
              Effect.as({
                type: "timeout" as const,
              }),
            ),
          ),
        )
        if (next.type === "received") return next.value
        if (next.type === "receive_error") return yield* Effect.fail(next.error)
        const firedAtMs = yield* Clock.currentTimeMillis
        const hostStalledMs = firedAtMs - nowMs - receiveTimeoutMs
        if (yield* placeWaitedFor(input.channel)) {
          liveness.startupDeadlineMs = firedAtMs + input.startupTimeoutMs
          return yield* awaitStartup(
            input,
            liveness,
            liveness.startupDeadlineMs,
          )
        }
        if (hostStalledMs < input.policy.heartbeat.intervalMs)
          return yield* Effect.fail(runnerStartDeadlineMissed())
        liveness.startupDeadlineMs = startupDeadlineMs + hostStalledMs
        return yield* awaitStartup(input, liveness, liveness.startupDeadlineMs)
      })

    const awaitBeating = (input: ReadFinalInput, liveness: RunnerLiveness) =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) => {
        liveness.waitingSinceMs = nowMs
        return Effect.map(input.channel.receive, (envelope) => {
          liveness.waitingSinceMs = null
          return envelope
        })
      })

    const watchHeartbeat = (
      input: ReadFinalInput,
      liveness: RunnerLiveness,
    ): Effect.Effect<never, RunnerError> =>
      Effect.gen(function* () {
        const timeoutMs = input.heartbeatTimeoutMs
        let waitingForPlace = false
        const showPlaceQuiet = (statement: string | null) =>
          input.onPlaceQuiet === undefined
            ? Effect.void
            : input.onPlaceQuiet(statement).pipe(Effect.ignore)
        const placeQuietForMs =
          input.channel.placeQuietForMs ?? Effect.succeed(0)
        yield* Effect.addFinalizer(() =>
          waitingForPlace ? showPlaceQuiet(null) : Effect.void,
        )
        while (true) {
          const nowMs = yield* Clock.currentTimeMillis
          if (
            waitingForPlace &&
            (liveness.waitingSinceMs === null ||
              (yield* placeQuietForMs) < PLACE_QUIET_MS)
          ) {
            waitingForPlace = false
            yield* showPlaceQuiet(null)
            yield* Effect.logInfo(
              "The place a turn runs in answers again, so the turn goes on.",
              { taskId: input.policy.taskId, attemptId: input.turn.attemptId },
            )
          }
          const waitingSinceMs =
            liveness.startupDeadlineMs === null ? liveness.waitingSinceMs : null
          const sleepMs =
            waitingSinceMs === null
              ? timeoutMs
              : Math.max(1, waitingSinceMs + timeoutMs - nowMs)
          yield* Effect.sleep(Duration.millis(sleepMs))
          const firedAtMs = yield* Clock.currentTimeMillis
          if (
            firedAtMs - nowMs - sleepMs >=
            input.policy.heartbeat.intervalMs
          ) {
            if (liveness.waitingSinceMs !== null)
              liveness.waitingSinceMs = firedAtMs
            continue
          }
          if (
            liveness.startupDeadlineMs === null &&
            liveness.waitingSinceMs !== null &&
            firedAtMs - liveness.waitingSinceMs >= timeoutMs
          ) {
            const quietMs = yield* placeQuietForMs
            if (
              quietMs >= PLACE_QUIET_MS &&
              quietMs < Duration.toMillis(PLACE_AWAY_WAIT)
            ) {
              liveness.waitingSinceMs = firedAtMs
              if (!waitingForPlace) {
                waitingForPlace = true
                yield* showPlaceQuiet(PLACE_QUIET_STATEMENT)
                yield* Effect.logInfo(
                  "The place a turn runs in stopped answering, so the turn waits for it instead of ending.",
                  {
                    taskId: input.policy.taskId,
                    attemptId: input.turn.attemptId,
                    quietMs,
                  },
                )
              }
              continue
            }
            if (quietMs >= Duration.toMillis(PLACE_AWAY_WAIT))
              return yield* Effect.fail(
                runnerProtocolError({
                  code: "heartbeat_timeout",
                  message:
                    "Its place did not answer for 16 minutes, so Outer ended the turn.",
                  fatal: true,
                  retryable: false,
                }),
              )
            return yield* Effect.fail(
              runnerProtocolError({
                code: "heartbeat_timeout",
                message: `Runner heartbeat timed out after ${timeoutMs}ms.`,
                fatal: true,
                retryable: false,
              }),
            )
          }
        }
      }).pipe(Effect.scoped)

    const readFinal = (
      input: ReadFinalInput,
    ): Effect.Effect<RunnerFinalOutput, RunnerError> =>
      Effect.suspend(() => {
        const liveness: RunnerLiveness = {
          waitingSinceMs: null,
          startupDeadlineMs: input.startupDeadlineMs,
        }
        return Effect.raceFirst(
          readNext(input, liveness),
          watchHeartbeat(input, liveness),
        )
      })

    const readNext = (
      input: ReadFinalInput,
      liveness: RunnerLiveness,
    ): Effect.Effect<RunnerFinalOutput, RunnerError> =>
      readOne(input, liveness).pipe(
        Effect.flatMap((read) =>
          read.final === undefined
            ? readNext(input, liveness)
            : Effect.succeed(read.final),
        ),
      )

    const readOne = (
      input: ReadFinalInput,
      liveness: RunnerLiveness,
    ): Effect.Effect<RunnerRead, RunnerError> =>
      Effect.gen(function* () {
        const envelope =
          liveness.startupDeadlineMs === null
            ? yield* awaitBeating(input, liveness)
            : yield* awaitStartup(input, liveness, liveness.startupDeadlineMs)
        const continueReading = (startupReady = false): RunnerRead => {
          if (startupReady) liveness.startupDeadlineMs = null
          return { final: undefined }
        }
        const dispatchDecision = yield* Effect.try({
          try: () =>
            input.dispatcher.dispatch({
              envelope,
              direction: "runnerToHost",
            }),
          catch: (error) =>
            error instanceof RunnerTransportResourceExhaustedError
              ? transportCapacityError(error)
              : runnerProtocolError({
                  code: "invalid_envelope",
                  message: messageFromUnknown(error),
                  fatal: true,
                  retryable: false,
                }),
        })
        if (dispatchDecision.disposition === "terminal_no_mutation") {
          return continueReading()
        }
        const bindingIssue = inboundEnvelopeBindingIssue({
          turn: input.turn,
          policy: input.policy,
          envelope,
        })
        if (bindingIssue) {
          return yield* Effect.fail(
            runnerProtocolError({
              code: "invalid_envelope",
              message: bindingIssue,
              fatal: true,
              retryable: false,
            }),
          )
        }
        const repairedCharacters = repairedCharactersOf(envelope)
        if (repairedCharacters > 0 && input.onTextRepaired !== undefined)
          yield* input.onTextRepaired(repairedCharacters)
        switch (envelope.kind) {
          case "runner.file.response": {
            const waiting = input.fileRequests.get(envelope.payload.requestId)
            if (waiting !== undefined)
              yield* Deferred.complete(
                waiting,
                fileAnswerOf(envelope.payload.result, envelope.attachment),
              )
            if (liveness.startupDeadlineMs !== null)
              liveness.startupDeadlineMs = Math.max(
                liveness.startupDeadlineMs,
                (yield* Clock.currentTimeMillis) + input.startupTimeoutMs,
              )
            return continueReading()
          }
          case "executor.steered":
            yield* settleRunnerSteer({
              steers: input.steers,
              steerId: envelope.payload.steerId,
              taken: envelope.payload.taken,
            })
            return continueReading()
          case "runner.event": {
            if (input.onEvent) {
              yield* input.onEvent(envelope.payload)
            }
            const startupReady =
              envelope.payload.type === "runner.state" &&
              (envelope.payload.state === "ready" ||
                envelope.payload.state === "running")
            return continueReading(startupReady)
          }
          case "host.rpc.request": {
            const request = yield* validateHostRpcRequestPayload(
              envelope.payload,
            )
            if (input.pendingHostRpcOperations.has(request.requestId)) {
              return yield* Effect.fail(
                runnerProtocolError({
                  code: "invalid_envelope",
                  message: `Runner host RPC request id ${request.requestId} is already outstanding.`,
                  fatal: true,
                  retryable: false,
                }),
              )
            }
            const transportReservation = yield* Effect.try({
              try: () => input.transportAdmission.reserveCorrelatedOperation(),
              catch: transportCapacityError,
            })
            const completed = yield* Deferred.make<void>()
            const cancellation = yield* Deferred.make<void>()
            input.pendingHostRpcResponses.add(completed)
            input.pendingResponseCancellations.add(cancellation)
            input.pendingHostRpcOperations.set(request.requestId, {
              cancellation,
              completed,
              transportReservation,
              contextPlaceCall: isContextPlaceCall(request),
            })
            const answered = respondToHostRpc({
              channel: input.channel,
              dispatcher: input.dispatcher,
              request,
              onHostRpcRequest: input.onHostRpcRequest,
              ceilingBytes: runnerEnvelopeCeilingBytes(
                input.policy.transportPolicy,
                "hostToRunner",
                "ordinary",
              ),
            })
            yield* (
              hostSaysStillWorking(request.method)
                ? answered.pipe(
                    Effect.raceFirst(
                      sayStillWorking({
                        channel: input.channel,
                        dispatcher: input.dispatcher,
                        request,
                        every: Duration.millis(
                          input.policy.heartbeat.stillWorking.intervalMs,
                        ),
                      }),
                    ),
                  )
                : answered
            ).pipe(
              Effect.raceFirst(
                Deferred.await(cancellation).pipe(
                  Effect.andThen(Effect.interrupt),
                ),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  input.pendingHostRpcOperations.delete(request.requestId)
                  input.pendingHostRpcResponses.delete(completed)
                  input.pendingResponseCancellations.delete(cancellation)
                  transportReservation.release()
                }).pipe(
                  Effect.andThen(Deferred.succeed(completed, undefined)),
                  Effect.andThen(
                    recordsToolResult(request)
                      ? announceToolResultRecorded(input.toolResultRecorded)
                      : Effect.void,
                  ),
                ),
              ),
              Effect.forkDetach({ startImmediately: true }),
              Effect.asVoid,
            )
            return continueReading()
          }
          case "host.rpc.cancel": {
            const pending = input.pendingHostRpcOperations.get(
              envelope.payload.requestId,
            )
            if (pending) {
              yield* Deferred.succeed(pending.cancellation, undefined)
              yield* Deferred.await(pending.completed)
            }
            yield* sendEnvelope({
              channel: input.channel,
              dispatcher: input.dispatcher,
              envelope: hostRpcCancellationAckEnvelope({
                requestId: envelope.payload.requestId,
                turn: envelope.payload.turn,
                status: pending ? "cancelled" : "already_terminal",
              }),
            })
            return continueReading()
          }
          case "runner.tool_program.resolution_ack": {
            const acknowledgement = envelope.payload
            const pending = input.pendingToolProgramHostResolutions.get(
              acknowledgement.resolutionId,
            )
            if (
              !pending ||
              pending.resolution.command.executionId !==
                acknowledgement.executionId ||
              !sameProtocolValue(
                pending.resolution.owner,
                acknowledgement.owner,
              ) ||
              pending.resolution.manifestFingerprint !==
                acknowledgement.manifestFingerprint
            ) {
              return yield* Effect.fail(
                runnerProtocolError({
                  code: "invalid_envelope",
                  message:
                    "Runner Tool Program resolution acknowledgement does not match an outstanding exact host resolution.",
                  fatal: true,
                  retryable: false,
                }),
              )
            }
            input.pendingToolProgramHostResolutions.delete(
              acknowledgement.resolutionId,
            )
            pending.transportReservation.release()
            yield* Deferred.succeed(pending.acknowledgement, acknowledgement)
            return continueReading()
          }
          case "runner.final":
            yield* input.onFinal
            for (const pending of input.pendingHostRpcOperations.values()) {
              if (pending.contextPlaceCall)
                yield* Deferred.succeed(pending.cancellation, undefined)
            }
            yield* Effect.all(
              [...input.pendingHostRpcResponses].map(Deferred.await),
              {
                concurrency:
                  input.policy.transportPolicy.maxInFlightCorrelatedOperations,
              },
            ).pipe(Effect.asVoid)
            return { final: envelope.payload }
          default:
            return yield* Effect.fail(
              runnerProtocolError({
                code: "unknown_message_type",
                message: `Unexpected runner envelope kind: ${envelope.kind}`,
                fatal: true,
                retryable: false,
              }),
            )
        }
      })

    return RunnerLifecycleService.of({
      run: (input) =>
        Effect.gen(function* () {
          const policy = input.policy
          const turn = input.turn
          const dispatcher = makeRunnerTransportDispatcher({
            turn,
            policy: policy.transportPolicy,
            ...(policy.executionSurfaceExecution?.runtimeManifestFingerprint
              ? {
                  runtimeManifestFingerprint:
                    policy.executionSurfaceExecution.runtimeManifestFingerprint,
                }
              : {}),
          })
          const pendingToolProgramHostResolutions = new Map<
            string,
            PendingToolProgramHostResolution
          >()
          const pendingHostRpcResponses = new Set<Deferred.Deferred<void>>()
          const pendingHostRpcOperations = new Map<
            string,
            PendingHostRpcOperation
          >()
          const pendingResponseCancellations = new Set<
            Deferred.Deferred<void>
          >()
          const transportAdmission = makeRunnerTransportAdmission(
            policy.transportPolicy,
          )
          if (input.onToolProgramHostControl) {
            const surface = policy.executionSurfaceExecution
            const control: RunnerToolProgramHostControl = {
              resolvePause: ({ owner, command }) =>
                Effect.gen(function* () {
                  if (
                    !surface?.runtimeManifestFingerprint ||
                    owner.taskId !== policy.taskId ||
                    owner.attemptId !== turn.attemptId ||
                    owner.surfaceId !== surface.surfaceId ||
                    owner.runtimeManifestFingerprint !==
                      surface.runtimeManifestFingerprint ||
                    command.taskId !== policy.taskId ||
                    command.attemptId !== turn.attemptId
                  ) {
                    return yield* Effect.fail(
                      runnerProtocolError({
                        code: "invalid_envelope",
                        message:
                          "Host Tool Program resolution does not match the initialized Task, Invocation, Attempt, or execution-surface manifest.",
                        fatal: true,
                        retryable: false,
                      }),
                    )
                  }
                  if (
                    pendingToolProgramHostResolutions.has(command.resolutionId)
                  ) {
                    return yield* Effect.fail(
                      runnerProtocolError({
                        code: "invalid_envelope",
                        message:
                          "Host Tool Program resolution id is already outstanding.",
                        fatal: true,
                        retryable: false,
                      }),
                    )
                  }
                  const resolution: RunnerToolProgramHostResolution = {
                    attemptId: turn.attemptId,
                    grantId: turn.grantId,
                    schemaVersion: TOOL_PROGRAM_HOST_RESOLUTION_SCHEMA_VERSION,
                    owner,
                    manifestFingerprint: surface.runtimeManifestFingerprint,
                    command,
                  }
                  const acknowledgement = yield* Deferred.make<
                    RunnerToolProgramHostResolutionAck,
                    RunnerError
                  >()
                  const transportReservation = yield* Effect.try({
                    try: () => transportAdmission.reserveCorrelatedOperation(),
                    catch: transportCapacityError,
                  })
                  const resolveEnvelope = runnerEnvelope({
                    kind: "host.tool_program.resolve",
                    payload: resolution,
                  })
                  let reservationReleased = false
                  const releasePending = Effect.sync(() => {
                    const stillPending =
                      pendingToolProgramHostResolutions.get(
                        command.resolutionId,
                      )?.acknowledgement === acknowledgement
                    if (stillPending) {
                      pendingToolProgramHostResolutions.delete(
                        command.resolutionId,
                      )
                      dispatcher.abandon(resolveEnvelope)
                    }
                    if (!reservationReleased) {
                      reservationReleased = true
                      transportReservation.release()
                    }
                  })
                  pendingToolProgramHostResolutions.set(command.resolutionId, {
                    resolution,
                    acknowledgement,
                    transportReservation,
                  })
                  return yield* Effect.gen(function* () {
                    yield* sendEnvelope({
                      channel: input.channel,
                      dispatcher,
                      envelope: resolveEnvelope,
                    })
                    const timeoutMs = Math.max(
                      1,
                      Math.min(
                        policy.heartbeat.timeoutMs,
                        Date.parse(command.expiresAt) - Date.now(),
                      ),
                    )
                    return yield* Deferred.await(acknowledgement).pipe(
                      Effect.raceFirst(
                        Effect.sleep(Duration.millis(timeoutMs)).pipe(
                          Effect.andThen(
                            Effect.fail(
                              runnerProtocolError({
                                code: "heartbeat_timeout",
                                message:
                                  "Tool Program host-resolution acknowledgement timed out.",
                                fatal: true,
                                retryable: false,
                              }),
                            ),
                          ),
                        ),
                      ),
                    )
                  }).pipe(Effect.ensuring(releasePending))
                }),
            }
            yield* input.onToolProgramHostControl(control)
          }
          const fileRequests = new Map<
            string,
            Deferred.Deferred<RunnerWorkspaceFileAnswer, Error>
          >()
          let fileRequestSequence = 0
          const sendInterrupt = (reason: string) =>
            sendEnvelope({
              channel: input.channel,
              dispatcher,
              envelope: runnerEnvelope({
                kind: "executor.interrupt",
                payload: {
                  attemptId: turn.attemptId,
                  grantId: turn.grantId,
                  reason,
                },
              }),
            })
          const steers: RunnerSteers = {
            pending: new Map(),
            fallbacks: [],
            interrupted: false,
          }
          const toolResultRecorded = new Set<Deferred.Deferred<void>>()
          const releaseSteering = Effect.sync(() => {
            if (activeRunners.get(turn.attemptId)?.steers === steers)
              activeRunners.delete(turn.attemptId)
          }).pipe(
            Effect.andThen(announceToolResultRecorded(toolResultRecorded)),
          )
          let filePortEnded = false
          const failFileRequests = Effect.gen(function* () {
            filePortEnded = true
            const pending = [...fileRequests.values()]
            fileRequests.clear()
            for (const waiting of pending)
              yield* Deferred.fail(
                waiting,
                new RunnerPlaceInactiveError({
                  message:
                    "The Attempt ended before its named file transfer completed.",
                }),
              )
          })
          const liveCall = policy.liveCall
          if (liveCall) yield* openLiveCall(turn.attemptId)
          const file: RunnerFilePort = (operation) =>
            Effect.gen(function* () {
              if (
                filePortEnded ||
                activeRunners.get(turn.attemptId)?.steers !== steers
              )
                return yield* Effect.fail(
                  new RunnerPlaceInactiveError({
                    message:
                      "The Task's folder copy is not held by an active place.",
                  }),
                )
              const requestId = `file:${turn.attemptId}:${++fileRequestSequence}`
              const waiting = yield* Deferred.make<
                RunnerWorkspaceFileAnswer,
                Error
              >()
              fileRequests.set(requestId, waiting)
              return yield* sendEnvelope({
                channel: input.channel,
                dispatcher,
                envelope: runnerEnvelope({
                  kind: "runner.file.request",
                  payload: {
                    attemptId: turn.attemptId,
                    grantId: turn.grantId,
                    requestId,
                    operation,
                  },
                }),
              }).pipe(
                Effect.mapError((error) => new Error(error.message)),
                Effect.flatMap((sent) =>
                  sent
                    ? Deferred.await(waiting)
                    : Effect.fail(
                        new RunnerPlaceInactiveError({
                          message:
                            "The Attempt ended before its named file transfer completed.",
                        }),
                      ),
                ),
                Effect.timeout("30 seconds"),
                Effect.ensuring(
                  Effect.sync(() => fileRequests.delete(requestId)),
                ),
              )
            })
          activeRunners.set(turn.attemptId, {
            ready: false,
            takesSteers: policy.takesSteers,
            file,
            steers,
            toolResultRecorded,
            sendSteer: (steer) =>
              sendEnvelope({
                channel: input.channel,
                dispatcher,
                envelope: runnerEnvelope({
                  kind: "executor.steer",
                  payload: runnerSteerPayload(turn, steer),
                }),
              }).pipe(
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
              ),
            interrupt: (reason) =>
              Effect.sync(() => {
                steers.interrupted = true
              }).pipe(
                Effect.andThen(sendInterrupt(reason)),
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
              ),
          })
          let turnDispatchStarted = false
          return yield* Effect.gen(function* () {
            const prepared = yield* input.input
            if (steers.interrupted) return yield* Effect.interrupt
            turnDispatchStarted = true
            const heldForFiles = prepared.following.length > 0
            const payload: Types.Mutable<RunnerExecutorTurn> = {
              sessionId: input.sessionId,
              attemptId: turn.attemptId,
              grantId: turn.grantId,
              input: turnInputForModel(prepared.input),
            }
            if (heldForFiles) payload.heldForFiles = true
            if (prepared.compactFirst === true) payload.compactFirst = true
            yield* sendEnvelope({
              channel: input.channel,
              dispatcher,
              envelope: runnerEnvelope({ kind: "executor.turn", payload }),
            })
            const active = activeRunners.get(turn.attemptId)
            if (active !== undefined && active.steers === steers)
              active.ready = true
            const waiter = runnerWaiters.get(turn.attemptId)
            runnerWaiters.delete(turn.attemptId)
            if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined)
            if (heldForFiles)
              yield* placeFollowingFiles({
                request: file,
                attemptId: turn.attemptId,
                following: prepared.following,
              }).pipe(Effect.forkChild({ startImmediately: true }))
            const startupTimeoutMs = Math.max(
              RUNNER_STARTUP_TIMEOUT_MS,
              policy.heartbeat.timeoutMs,
            )
            const startupStartedAtMs = yield* Clock.currentTimeMillis
            return yield* readFinal({
              ...input,
              heartbeatTimeoutMs: Math.max(1, policy.heartbeat.timeoutMs),
              startupDeadlineMs: startupStartedAtMs + startupTimeoutMs,
              startupTimeoutMs,
              pendingHostRpcResponses,
              toolResultRecorded,
              pendingResponseCancellations,
              pendingHostRpcOperations,
              pendingToolProgramHostResolutions,
              transportAdmission,
              dispatcher,
              steers,
              onFinal: releaseSteering.pipe(Effect.andThen(failFileRequests)),
              fileRequests,
            }).pipe(
              Effect.tapError((error) =>
                sendInterrupt(error.message).pipe(Effect.ignore),
              ),
            )
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                yield* releaseSteering
                yield* forgetRunnerWait(turn.attemptId)
                if (liveCall) yield* closeLiveCall(turn.attemptId)
                if (steers.interrupted && !turnDispatchStarted)
                  yield* input.unshown
                for (const steer of steers.pending.values())
                  if (yield* Deferred.succeed(steer.outcome, false))
                    yield* steer.untaken
                steers.pending.clear()
                if (steers.fallbacks.length > 0)
                  yield* Effect.forEach(steers.fallbacks, Fiber.await, {
                    concurrency: "unbounded",
                    discard: true,
                  })
                yield* failFileRequests
                const responseCompletions = [...pendingHostRpcResponses]
                for (const cancellation of pendingResponseCancellations) {
                  yield* Deferred.succeed(cancellation, undefined)
                }
                for (const pending of pendingToolProgramHostResolutions.values()) {
                  pending.transportReservation.release()
                  yield* Deferred.fail(
                    pending.acknowledgement,
                    runnerProtocolError({
                      code: "channel_closed",
                      message:
                        "Runner channel disconnected before host resolution acknowledgement.",
                      fatal: true,
                      retryable: false,
                    }),
                  ).pipe(Effect.ignore)
                }
                pendingToolProgramHostResolutions.clear()
                dispatcher.close()
                yield* Effect.forEach(responseCompletions, Deferred.await, {
                  concurrency: "unbounded",
                  discard: true,
                })
              }),
            ),
          )
        }),
    })
  }),
)
