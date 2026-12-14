import type {
  PlaceAnswer,
  PlaceOperation,
} from "@outer/gate/contracts/place-call"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { PlaceFileOutsideRealRoots } from "#outer/execution-host/place-real-roots"
import { EXEC_WORKER_OUT_OF_MEMORY } from "@outer/exec-server/worker-loss"
import {
  placeWaitedFor,
  RUNNER_STARTUP_TIMEOUT_MS,
  runnerStartDeadlineMissed,
  type RunnerHostRpcStreamEmitter,
} from "#outer/task/invocation/runtime/place-runner-service"
import {
  hostSaysStillWorking,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  runnerEnvelopeAttemptId,
  type ReceivedRunnerEnvelope,
  type RunnerEnvelope,
  type RunnerError,
  type RunnerExecutorCompaction,
  RunnerErrorSchema,
  type RunnerExecutorOpen,
  type RunnerExecutorSpare,
  type RunnerSessionConfiguration,
  type RunnerWorkerModelRequest,
  type RunnerWorkerSessionRequestMethod,
} from "@outer/invocation-runtime-protocol"
import type {
  RunnerChannel,
  RunnerRpcResponseResultByMethod,
} from "@outer/services/sandbox"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import { sha256Hex } from "#outer/crypto/hash"
import {
  gatewayIsStopping,
  untilGatewayStops,
} from "#outer/runtime/gateway-started"
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Queue,
  Schema,
  Scope,
  Semaphore,
  type Types,
} from "effect"
import * as Crypto from "@outer/utils/crypto"
import { openStartForModel } from "#outer/task/invocation/runtime/model-bound-text"

const TURN_HOLDS = 1_024
const WORKER_LOST_UNEXPLAINED = "The executor worker failed."

export type ExecutorWorkerLoss = {
  readonly reason: string
  readonly repeats: boolean
}
const LOST_TURNS_LET_GO_WITHIN = Duration.minutes(2)

type SessionFrame = Extract<
  RunnerEnvelope,
  { readonly kind: "executor.opened" | "executor.closed" }
>["payload"]

export type WorkerModelResult =
  RunnerRpcResponseResultByMethod[RunnerWorkerSessionRequestMethod]

export type WorkerModelTransport = (
  request: RunnerWorkerModelRequest,
  stream: RunnerHostRpcStreamEmitter,
) => Effect.Effect<WorkerModelResult, RunnerError>

type WorkerPacks = Pick<RuntimePackPluginCellBrokerApi, "handle"> & {
  readonly keep: Effect.Effect<void, Error, Scope.Scope>
}

type HostPacks = {
  readonly packs: WorkerPacks
  readonly scope: Scope.Closeable
  readonly plugin: string | null
  readonly sessionId: string
}

type WorkerSession = {
  readonly phase: "opening" | "open"
  readonly holds: "one" | "many" | undefined
  readonly scope: Scope.Closeable
  readonly requests: Map<string, Scope.Closeable>
  readonly stillWorkingEvery: Duration.Duration
  readonly modelTransport: WorkerModelTransport | undefined
  readonly packs: WorkerPacks
  readonly plugin: string | null
  readonly sessionId: string
  readonly key: string
  readonly taskId: string
  readonly digest: string
  readonly sessionEnvironment: string
  readonly ended: Effect.Effect<void>
}

type LiveTurn = {
  readonly sessionId: string
  readonly attemptId: string
  readonly grantId: string
  readonly frames: Queue.Queue<ReceivedRunnerEnvelope>
  readonly settled: Deferred.Deferred<void>
  readonly running: Effect.Effect<void>
  attached: boolean
}

type PendingFrame = {
  readonly kind: "executor.opened" | "executor.closed"
  readonly deferred: Deferred.Deferred<SessionFrame, Error>
}

const sessionEnvironmentOf = (configuration: RunnerSessionConfiguration) =>
  JSON.stringify(
    Object.entries(configuration.capabilities.sessionEnvironment ?? {}).sort(
      ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
    ),
  )

type EnvelopeBody<Envelope extends RunnerEnvelope = RunnerEnvelope> =
  Envelope extends RunnerEnvelope ? Pick<Envelope, "kind" | "payload"> : never

function protocolEnvelope(
  body: EnvelopeBody,
  envelopeId: string,
): RunnerEnvelope {
  return {
    protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
    envelopeId,
    sentAt: new Date().toISOString(),
    ...body,
  }
}

function workerError(cause: unknown): RunnerError {
  return {
    code: "channel_closed",
    message:
      cause instanceof Error ? cause.message : "The executor worker closed.",
    fatal: true,
    retryable: false,
  }
}

export function openExecutorWorker(input: { readonly channel: RunnerChannel }) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const packCallScope = yield* Scope.fork(scope)
    const crypto = yield* Crypto.Crypto
    const failed = yield* Deferred.make<never, Error>()
    const turnHolds = yield* Semaphore.make(TURN_HOLDS)
    const packCalls = yield* Semaphore.make(16)
    const pending = new Map<string, PendingFrame>()
    const placeFiles = new Map<string, Deferred.Deferred<PlaceAnswer, Error>>()
    const compactions = new Map<
      string,
      Deferred.Deferred<RunnerExecutorCompaction, Error>
    >()
    const lifecycles = makeKeyedPermits()
    const hostPermits = makeKeyedPermits()
    const sparePermits = makeKeyedPermits()
    const sessions = new Map<string, WorkerSession>()
    const keyed = new Map<string, WorkerSession>()
    const hosts = new Map<string, HostPacks>()
    const spares = new Map<string, Effect.Effect<void>>()
    const turns = new Map<string, LiveTurn>()
    const sessionTurns = new Map<string, LiveTurn>()
    const cutOff = new Set<string>()
    let loss: ExecutorWorkerLoss | undefined
    let processId: number | null = null
    let hostRestarts = 0
    let startMissed: RunnerError | undefined
    const fail = (cause: unknown) =>
      Effect.suspend(() => {
        if (Deferred.isDoneUnsafe(failed)) return Effect.void
        const lost = [...turns.keys()]
        for (const attemptId of lost) cutOff.add(attemptId)
        const error =
          cause instanceof Error
            ? cause
            : Schema.is(RunnerErrorSchema)(cause)
              ? new Error(cause.message, { cause })
              : new Error(WORKER_LOST_UNEXPLAINED, { cause })
        loss = {
          reason: error.message.split("\n")[0] ?? WORKER_LOST_UNEXPLAINED,
          repeats:
            Schema.is(RunnerErrorSchema)(cause) &&
            cause.details?.cellEnd === EXEC_WORKER_OUT_OF_MEMORY,
        }
        return Deferred.fail(failed, error).pipe(
          Effect.andThen(
            lost.length === 0
              ? Effect.void
              : Effect.logWarning(
                  "The executor worker was lost while it ran turns, so they were cut off.",
                  {
                    code: "executor_worker_lost",
                    processId,
                    attemptIds: lost,
                    cause: error.message,
                    ...(Schema.is(RunnerErrorSchema)(cause) &&
                    cause.details?.exitSignal !== undefined
                      ? { exitSignal: cause.details.exitSignal }
                      : {}),
                  },
                ),
          ),
          Effect.asVoid,
        )
      })
    let envelopeSequence = 0
    const channelFailed = (cause: RunnerError) => new Error(cause.message)
    const streamFailed = (cause: RunnerError) =>
      workerError(channelFailed(cause))
    const failAsStuck = Effect.suspend(() => {
      const missed = startMissed ?? runnerStartDeadlineMissed()
      startMissed = missed
      return fail(new Error(missed.message)).pipe(Effect.as(missed))
    })
    const stuck = failAsStuck.pipe(Effect.flatMap(Effect.fail))
    const lost = Deferred.await(failed).pipe(
      Effect.mapError((cause) => startMissed ?? workerError(cause)),
    )
    const startDeadline = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.millis(RUNNER_STARTUP_TIMEOUT_MS))
        if (!(yield* placeWaitedFor(input.channel))) return yield* stuck
      }
    })
    const withinStartDeadline = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(Effect.raceFirst(lost), Effect.raceFirst(startDeadline))
    const deliver = (envelope: RunnerEnvelope) =>
      withinStartDeadline(input.channel.send(envelope))
    const sendEnvelope = (body: EnvelopeBody) =>
      Effect.suspend(() =>
        deliver(protocolEnvelope(body, `executor:${++envelopeSequence}`)),
      )
    const send = (body: EnvelopeBody) =>
      sendEnvelope(body).pipe(Effect.mapError(channelFailed))
    const forget = (session: WorkerSession) =>
      Effect.gen(function* () {
        if (sessions.get(session.sessionId) === session)
          sessions.delete(session.sessionId)
        if (keyed.get(session.key) === session) keyed.delete(session.key)
        yield* Scope.close(session.scope, Exit.void)
      })
    const hostPacks = (host: string, sessionId: string) =>
      Effect.gen(function* () {
        const opened = sessions.get(sessionId)
        if (opened === undefined)
          return yield* Effect.fail(
            new Error("A harness host can start only from an open session."),
          )
        const packs = opened.packs
        const hostScope = yield* Scope.fork(scope)
        const entry: HostPacks = {
          packs,
          scope: hostScope,
          plugin: opened.plugin,
          sessionId,
        }
        yield* packs.keep.pipe(
          Scope.provide(hostScope),
          Effect.onError(() => Scope.close(hostScope, Exit.void)),
        )
        hosts.set(host, entry)
        return entry
      })
    const hostClosed = (host: string) =>
      Effect.suspend(() => {
        const entry = hosts.get(host)
        if (entry === undefined) return Effect.void
        hosts.delete(host)
        return Scope.close(entry.scope, Exit.void)
      })
    const endTurn = (turn: LiveTurn) => {
      if (turns.get(turn.attemptId) === turn) turns.delete(turn.attemptId)
      if (sessionTurns.get(turn.sessionId) === turn)
        sessionTurns.delete(turn.sessionId)
    }
    const receive = Effect.gen(function* () {
      const envelope = yield* input.channel.receive
      switch (envelope.kind) {
        case "executor.opened":
        case "executor.closed": {
          const sessionId = envelope.payload.sessionId
          const expected = pending.get(sessionId)
          if (envelope.kind === "executor.opened")
            processId = envelope.payload.processId
          if (expected?.kind === envelope.kind) {
            yield* Deferred.succeed(expected.deferred, envelope.payload)
            return
          }
          if (expected !== undefined) {
            yield* Deferred.fail(
              expected.deferred,
              new Error("The executor session closed while it was opening."),
            )
            return
          }
          const ended = sessions.get(sessionId)
          if (envelope.kind === "executor.closed" && ended !== undefined) {
            const endedTurn = sessionTurns.get(sessionId)
            if (endedTurn !== undefined) endTurn(endedTurn)
            yield* forget(ended)
            if (endedTurn !== undefined)
              yield* Deferred.succeed(endedTurn.settled, undefined)
            yield* ended.ended.pipe(Effect.forkIn(scope))
          }
          const spareEnded = spares.get(sessionId)
          if (envelope.kind === "executor.closed" && spareEnded !== undefined) {
            spares.delete(sessionId)
            yield* spareEnded.pipe(Effect.forkIn(scope))
          }
          return
        }
        case "executor.model.cancel": {
          const current = sessions.get(envelope.payload.sessionId)
          const request = current?.requests.get(envelope.payload.requestId)
          if (request !== undefined) yield* Scope.close(request, Exit.void)
          return
        }
        case "executor.model.request": {
          const request = envelope.payload
          const current = sessions.get(request.sessionId)
          const answer = (
            result:
              | { readonly ok: true; readonly result: WorkerModelResult }
              | { readonly ok: false; readonly error: RunnerError },
          ) =>
            send({
              kind: "executor.model.response",
              payload: {
                sessionId: request.sessionId,
                requestId: request.requestId,
                ...result,
              },
            })
          if (current?.modelTransport === undefined) {
            yield* answer({
              ok: false,
              error: workerError(
                new Error(
                  "The executor worker has no authorized provider connection.",
                ),
              ),
            })
            return
          }
          if (current.requests.has(request.requestId)) {
            yield* answer({
              ok: false,
              error: workerError(
                new Error("The worker provider request id is already in use."),
              ),
            })
            return
          }
          const requestScope = yield* Scope.fork(current.scope)
          current.requests.set(request.requestId, requestScope)
          if (hostSaysStillWorking(request.method))
            yield* Effect.sleep(current.stillWorkingEvery).pipe(
              Effect.andThen(
                sendEnvelope({
                  kind: "executor.model.working",
                  payload: {
                    sessionId: request.sessionId,
                    requestId: request.requestId,
                  },
                }).pipe(Effect.ignore),
              ),
              Effect.forever,
              Effect.forkIn(requestScope),
            )
          let sequence = 0
          const requestFiber = yield* current
            .modelTransport(request, {
              emit: (event) =>
                sendEnvelope({
                  kind: "executor.model.stream",
                  payload: {
                    sessionId: request.sessionId,
                    requestId: request.requestId,
                    sequence: sequence++,
                    event,
                  },
                }).pipe(Effect.mapError(streamFailed)),
            })
            .pipe(
              Effect.matchEffect({
                onSuccess: (result) => answer({ ok: true, result }),
                onFailure: (error) => answer({ ok: false, error }),
              }),
              Effect.onInterrupt(() =>
                answer({
                  ok: false,
                  error: workerError(
                    new Error("The worker provider request was cancelled."),
                  ),
                }).pipe(Effect.ignore),
              ),
              Effect.ensuring(
                Effect.sync(() => current.requests.delete(request.requestId)),
              ),
              Effect.catchCause((cause) => fail(Cause.squash(cause))),
              Effect.forkIn(requestScope),
            )
          yield* Fiber.await(requestFiber).pipe(
            Effect.andThen(Scope.close(requestScope, Exit.void)),
            Effect.forkIn(current.scope),
          )
          return
        }
        case "executor.compaction": {
          const waiting = compactions.get(envelope.payload.requestId)
          if (waiting === undefined) return
          compactions.delete(envelope.payload.requestId)
          yield* Deferred.succeed(waiting, envelope.payload)
          return
        }
        case "place.filed": {
          const waiting = placeFiles.get(envelope.payload.requestId)
          if (waiting === undefined) return
          placeFiles.delete(envelope.payload.requestId)
          yield* envelope.payload.answer !== undefined
            ? Deferred.succeed(waiting, envelope.payload.answer)
            : envelope.payload.refused === true &&
                envelope.payload.error !== undefined
              ? Deferred.fail(
                  waiting,
                  new PlaceFileOutsideRealRoots({
                    located: envelope.payload.error,
                    hardLinked: envelope.payload.hardLinked === true,
                  }),
                )
              : Deferred.fail(
                  waiting,
                  new Error(
                    envelope.payload.error ?? "The runner did not answer.",
                  ),
                )
          return
        }
        case "executor.pack": {
          const { sessionId, host, ...call } = envelope.payload
          const answered = Effect.gen(function* () {
            if (call.operation === "release") {
              if (host !== undefined)
                yield* hostPermits.withPermit(host, hostClosed(host))
              return undefined
            }
            const packs =
              host === undefined
                ? sessions.get(sessionId)?.packs
                : (yield* hostPermits.withPermit(
                    host,
                    Effect.suspend(() => {
                      const existing = hosts.get(host)
                      return existing !== undefined
                        ? Effect.succeed(existing)
                        : hostPacks(host, sessionId).pipe(
                            Effect.orElseSucceed(() => undefined),
                          )
                    }),
                  ))?.packs
            if (packs === undefined)
              return yield* Effect.fail(
                new Error("This session has no runtime packs."),
              )
            return yield* packs.handle(call)
          }).pipe(
            Effect.result,
            Effect.flatMap((result) =>
              send({
                kind: "executor.packed",
                payload: {
                  sessionId,
                  requestId: call.requestId,
                  ...(result._tag === "Success"
                    ? { result: result.success }
                    : { error: result.failure.message }),
                },
              }),
            ),
            Effect.catchCause((cause) => fail(Cause.squash(cause))),
          )
          yield* packCalls
            .withPermits(1)(answered)
            .pipe(Effect.forkIn(packCallScope))
          return
        }
        case "runner.final": {
          const current = turns.get(envelope.payload.attemptId)
          if (current !== undefined) {
            endTurn(current)
            yield* Deferred.succeed(current.settled, undefined)
            if (current.attached) yield* Queue.offer(current.frames, envelope)
          }
          return
        }
        default: {
          const attemptId = runnerEnvelopeAttemptId(envelope)
          const current =
            attemptId === undefined ? undefined : turns.get(attemptId)
          if (current?.attached !== true) return
          if (
            envelope.kind === "runner.event" &&
            envelope.payload.type === "runner.state" &&
            envelope.payload.state === "running"
          )
            yield* current.running.pipe(Effect.forkIn(scope))
          yield* Queue.offer(current.frames, envelope)
        }
      }
    })
    yield* Effect.forever(receive).pipe(
      Effect.catchCause((cause) => fail(Cause.squash(cause))),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() =>
      fail(new Error("The executor worker closed.")),
    )
    const idle = (session: WorkerSession | undefined) =>
      Effect.suspend(() => {
        const turn =
          session === undefined
            ? undefined
            : sessionTurns.get(session.sessionId)
        return turn === undefined
          ? Effect.void
          : Effect.raceFirst(
              Deferred.await(turn.settled),
              Deferred.await(failed),
            )
      })
    const lifecycleFrame = (
      frame:
        | {
            readonly kind: "executor.open"
            readonly payload: RunnerExecutorOpen
          }
        | {
            readonly kind: "executor.spare"
            readonly payload: RunnerExecutorSpare
          }
        | {
            readonly kind: "executor.close"
            readonly payload: { readonly sessionId: string }
          },
    ) =>
      Effect.gen(function* () {
        const payload = frame.payload
        const expected: PendingFrame = {
          kind:
            frame.kind === "executor.close"
              ? "executor.closed"
              : "executor.opened",
          deferred: yield* Deferred.make<SessionFrame, Error>(),
        }
        pending.set(payload.sessionId, expected)
        return yield* withinStartDeadline(
          sendEnvelope(frame).pipe(
            Effect.andThen(Deferred.await(expected.deferred)),
          ),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (pending.get(payload.sessionId) === expected)
                pending.delete(payload.sessionId)
            }),
          ),
        )
      })
    const closeOpen = (session: WorkerSession) =>
      Effect.gen(function* () {
        yield* Effect.raceFirst(idle(session), untilGatewayStops)
        if (sessions.get(session.sessionId) !== session) return
        if (yield* gatewayIsStopping) {
          yield* forget(session)
          return
        }
        yield* Effect.raceFirst(
          lifecycleFrame({
            kind: "executor.close",
            payload: { sessionId: session.sessionId },
          }).pipe(Effect.asVoid),
          untilGatewayStops,
        ).pipe(Effect.ensuring(forget(session)))
      })
    const closeKey = (key: string) =>
      lifecycles.withPermit(
        key,
        Effect.suspend(() => {
          const current = keyed.get(key)
          return current === undefined ? Effect.void : closeOpen(current)
        }),
      )
    const closeTask = (taskId: string) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...keyed.values()]
            .filter((session) => session.taskId === taskId)
            .map((session) => session.key),
          closeKey,
          { concurrency: "unbounded", discard: true },
        ),
      )
    const close = Effect.suspend(() =>
      Effect.forEach([...keyed.keys()], closeKey, {
        concurrency: "unbounded",
        discard: true,
      }),
    )
    const session$ = (request: {
      readonly attemptId?: string
      readonly modelTransport?: WorkerModelTransport
      readonly packs: WorkerPacks
      readonly plugin: string | null
      readonly configuration: RunnerSessionConfiguration
      readonly digest: string
      readonly harness: string
      readonly resume: boolean
      readonly start: RunnerExecutorOpen["start"]
      readonly ended: Effect.Effect<void>
    }) =>
      Effect.gen(function* () {
        const key = yield* sha256Hex([
          request.configuration.session.taskId,
          request.harness,
        ]).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError(
            (cause) => new Error("The executor session id failed.", { cause }),
          ),
        )
        return yield* lifecycles.withPermit(
          key,
          Effect.gen(function* () {
            const previous = keyed.get(key)
            const sessionEnvironment = sessionEnvironmentOf(
              request.configuration,
            )
            yield* idle(previous)
            const stillOpen =
              previous !== undefined &&
              sessions.get(previous.sessionId) === previous &&
              keyed.get(key) === previous
            if (
              stillOpen &&
              previous.phase === "open" &&
              previous.digest === request.digest &&
              previous.sessionEnvironment === sessionEnvironment
            ) {
              const adopted: WorkerSession = {
                ...previous,
                modelTransport: request.modelTransport,
                packs: request.packs,
                plugin: request.plugin,
                ended: request.ended,
              }
              sessions.set(adopted.sessionId, adopted)
              keyed.set(key, adopted)
              return adopted
            }
            if (stillOpen) yield* closeOpen(previous)
            const opening: WorkerSession = {
              phase: "opening",
              holds: undefined,
              scope: yield* Scope.fork(scope),
              requests: new Map(),
              stillWorkingEvery: Duration.millis(
                request.configuration.heartbeat.stillWorking.intervalMs,
              ),
              modelTransport: request.modelTransport,
              packs: request.packs,
              plugin: request.plugin,
              sessionId: yield* crypto.randomUUIDv4,
              key,
              taskId: request.configuration.session.taskId,
              digest: request.digest,
              sessionEnvironment,
              ended: request.ended,
            }
            const open: Types.Mutable<RunnerExecutorOpen> = {
              sessionId: opening.sessionId,
              harnessSessionId: key,
              digest: request.digest,
              configuration: request.configuration,
            }
            if (request.resume) open.resume = true
            if (request.start !== undefined)
              open.start = openStartForModel(request.start)
            sessions.set(opening.sessionId, opening)
            keyed.set(key, opening)
            const frame = yield* lifecycleFrame({
              kind: "executor.open",
              payload: open,
            }).pipe(
              Effect.withSpan("task.invocation.executor.open", {
                attributes: {
                  taskId: request.configuration.session.taskId,
                  resume: request.resume,
                },
              }),
              Effect.onExit((exit) =>
                Exit.isFailure(exit)
                  ? forget(opening).pipe(
                      Effect.andThen(
                        send({
                          kind: "executor.close",
                          payload: { sessionId: opening.sessionId },
                        }).pipe(Effect.ignore),
                      ),
                    )
                  : Effect.void,
              ),
            )
            const opened: WorkerSession = {
              ...opening,
              phase: "open",
              holds: "holds" in frame ? frame.holds : undefined,
            }
            sessions.set(opened.sessionId, opened)
            keyed.set(key, opened)
            return opened
          }),
        )
      }).pipe(
        Effect.tapError((cause) =>
          Effect.gen(function* () {
            if (
              request.attemptId === undefined ||
              !Schema.is(RunnerErrorSchema)(cause) ||
              cause.code !== "channel_closed"
            )
              return
            cutOff.add(request.attemptId)
            yield* fail(cause)
          }),
        ),
      )
    const channel = (
      close: RunnerChannel["close"],
      running: Effect.Effect<void> = Effect.void,
    ) =>
      Effect.gen(function* () {
        const frames = yield* Queue.unbounded<ReceivedRunnerEnvelope>()
        let attached: LiveTurn | undefined
        const turnChannel: RunnerChannel = {
          placeQuietForMs: input.channel.placeQuietForMs,
          send: (envelope) =>
            Effect.gen(function* () {
              if (envelope.kind !== "executor.turn") {
                yield* deliver(envelope)
                return
              }
              const ref = envelope.payload
              const current: LiveTurn = {
                sessionId: ref.sessionId,
                attemptId: ref.attemptId,
                grantId: ref.grantId,
                frames,
                settled: yield* Deferred.make<void>(),
                running: yield* Effect.cached(running),
                attached: true,
              }
              attached = current
              turns.set(ref.attemptId, current)
              sessionTurns.set(ref.sessionId, current)
              if (Deferred.isDoneUnsafe(failed)) cutOff.add(ref.attemptId)
              yield* deliver(envelope).pipe(
                Effect.tapError(fail),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    endTurn(current)
                  }).pipe(
                    Effect.andThen(
                      Deferred.succeed(current.settled, undefined),
                    ),
                  ),
                ),
                Effect.withSpan("task.invocation.executor.turn", {
                  attributes: { attemptId: ref.attemptId },
                }),
              )
            }),
          receive: Effect.raceFirst(
            Queue.take(frames),
            Deferred.await(failed),
          ).pipe(Effect.mapError(workerError)),
          close: (reason) =>
            Effect.gen(function* () {
              const current = attached
              if (current !== undefined) {
                current.attached = false
                if (turns.get(current.attemptId) === current)
                  yield* send({
                    kind: "executor.interrupt",
                    payload: {
                      attemptId: current.attemptId,
                      grantId: current.grantId,
                      reason: reason.message ?? reason.code,
                    },
                  }).pipe(Effect.ignore)
              }
              yield* Queue.clear(frames)
              yield* close(reason)
            }),
        }
        return turnChannel
      })
    const spare = (request: {
      readonly from: string
      readonly spareId: string
      readonly processorDir: string
      readonly localHttpPorts: ReadonlyArray<number> | undefined
      readonly ended: Effect.Effect<void>
    }) =>
      sparePermits.withPermit(
        request.spareId,
        Effect.sync(() => spares.set(request.spareId, request.ended)).pipe(
          Effect.andThen(
            lifecycleFrame({
              kind: "executor.spare",
              payload: {
                sessionId: request.spareId,
                from: request.from,
                processorDir: request.processorDir,
                ...(request.localHttpPorts === undefined
                  ? {}
                  : { localHttpPorts: request.localHttpPorts }),
              },
            }),
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.sync(() => {
              spares.delete(request.spareId)
              return false
            }),
          ),
        ),
      )
    const unspare = (spareId: string) =>
      sparePermits.withPermit(
        spareId,
        Effect.sync(() => spares.delete(spareId)).pipe(
          Effect.andThen(
            lifecycleFrame({
              kind: "executor.close",
              payload: { sessionId: spareId },
            }),
          ),
          Effect.ignore,
        ),
      )
    const endPlugin = (pluginId: string) =>
      Effect.forEach(
        [...hosts].filter(([, entry]) => entry.plugin === pluginId),
        ([host, entry]) =>
          send({
            kind: "executor.unhost",
            payload: { sessionId: entry.sessionId, host },
          }).pipe(
            Effect.catch(() => hostPermits.withPermit(host, hostClosed(host))),
          ),
        { discard: true },
      )
    return {
      get processId(): number | null {
        return processId
      },
      get startMissed(): RunnerError | undefined {
        return startMissed
      },
      session: session$,
      placeFile: (operation: PlaceOperation) =>
        Effect.gen(function* () {
          const requestId = `place-file:${yield* crypto.randomUUIDv4}`
          const answered = yield* Deferred.make<PlaceAnswer, Error>()
          placeFiles.set(requestId, answered)
          return yield* send({
            kind: "place.file",
            payload: { requestId, operation },
          }).pipe(
            Effect.andThen(Deferred.await(answered)),
            Effect.raceFirst(Deferred.await(failed)),
            Effect.ensuring(
              Effect.sync(() => {
                placeFiles.delete(requestId)
              }),
            ),
          )
        }),
      compact: (sessionId: string) =>
        Effect.gen(function* () {
          const requestId = `compact:${yield* crypto.randomUUIDv4}`
          const answered = yield* Deferred.make<
            RunnerExecutorCompaction,
            Error
          >()
          compactions.set(requestId, answered)
          return yield* send({
            kind: "executor.compact",
            payload: { sessionId, requestId },
          }).pipe(
            Effect.andThen(Deferred.await(answered)),
            Effect.raceFirst(Deferred.await(failed)),
            Effect.ensuring(
              Effect.sync(() => {
                compactions.delete(requestId)
              }),
            ),
          )
        }),
      stopCompacting: (sessionId: string) =>
        send({
          kind: "executor.compact.stop",
          payload: { sessionId },
        }),
      spare,
      unspare,
      endPlugin,
      hostRestarts: () => hostRestarts,
      restartHosts: (pluginId: string, attemptId: string) =>
        Effect.gen(function* () {
          hostRestarts += 1
          const turn = turns.get(attemptId)
          if (turn !== undefined) {
            endTurn(turn)
            yield* Deferred.succeed(turn.settled, undefined)
          }
          if ([...hosts.values()].some((entry) => entry.plugin === pluginId))
            yield* endPlugin(pluginId)
          else yield* failAsStuck
        }),
      channel,
      closeTask,
      close,
      failed: Deferred.await(failed),
      hasFailed: Deferred.isDone(failed),
      holdTurn: turnHolds.withPermits(1),
      failedAndLetGo: Deferred.await(failed).pipe(
        Effect.tapError(() =>
          turnHolds
            .withPermits(TURN_HOLDS)(Effect.void)
            .pipe(Effect.timeout(LOST_TURNS_LET_GO_WITHIN), Effect.ignore),
        ),
      ),
      lostDuring: (attemptId: string) =>
        Effect.sync((): ExecutorWorkerLoss | null =>
          cutOff.has(attemptId)
            ? (loss ?? { reason: WORKER_LOST_UNEXPLAINED, repeats: false })
            : null,
        ),
    }
  })
}

export type ExecutorWorker = Effect.Success<
  ReturnType<typeof openExecutorWorker>
>
