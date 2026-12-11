import { hostModelEndpointOfLaunch } from "#outer/execution-host/host-model-endpoint"
import {
  HOOK_BODY_PIECE_BYTES,
  HOOK_ENDPOINT_BODY_MAX_BYTES,
  HOOK_ENDPOINT_BODY_READ_MAX_BYTES,
  HOOK_REQUEST_RECEIVED_BYTES_HEADER,
  hookRequestTooLargeMessage,
  serveLocalEndpointOn,
  readHookEndpointBody,
} from "@outer/invocation-runtime/host/model-transport-endpoint"
import { modelRequestWithAgedImages } from "@outer/processor"
import {
  type RunnerError,
  type RunnerHostRpcRequest,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  decodeRunnerRpcRequestPayload,
  type RunnerRpcRequestPayloadByMethod,
  type RunnerRpcResponseResultByMethod,
} from "@outer/services/sandbox"
import { Deferred, Effect, Exit, FiberSet, Scope } from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import * as Base64 from "effect/encoding/Base64"

type ModelEndpointMethod =
  | "host.hook_endpoint.serve"
  | "host.hook_endpoint.take"
  | "host.hook_endpoint.read_body"
  | "host.hook_endpoint.answer"
  | "host.hook_endpoint.answer_body"
  | "host.hook_endpoint.close"

type RelayedRequest = NonNullable<
  RunnerRpcResponseResultByMethod["host.hook_endpoint.take"]["request"]
>

type HookRelay = {
  readonly waiting: Array<RelayedRequest>
  readonly answers: Map<string, Deferred.Deferred<Response>>
  readonly bodies: Map<string, Uint8Array>
  readonly streams: Map<string, ReadableStreamDefaultController<Uint8Array>>
  readonly withdrawn: Array<string>
  readonly arrivals: Set<Deferred.Deferred<void>>
  open: boolean
}

const HOOK_TAKE_REARM = "20 seconds"
const HOOK_ENDPOINT_CLOSED = 503
const hookEndpointsServed = { count: 0 }
const HOOK_REQUEST_TOO_LARGE = 413
const HOOK_REQUEST_WITHDRAWN = 499
const HOOK_ANSWER_BROKE_OFF =
  "The harness runtime's answer to this request broke off."
const HOOK_ENDPOINT_CLOSED_MID_ANSWER =
  "The hook endpoint closed before its answer ended."

function clientGone(request: Request) {
  return Effect.callback<void>((resume) => {
    if (request.signal.aborted) return resume(Effect.void)
    const gone = () => resume(Effect.void)
    request.signal.addEventListener("abort", gone, { once: true })
    return Effect.sync(() => request.signal.removeEventListener("abort", gone))
  })
}

function wakeArrivals(relay: HookRelay) {
  for (const arrival of relay.arrivals) Deferred.doneUnsafe(arrival, Exit.void)
  relay.arrivals.clear()
}

function askRunnerToWithdraw(relay: HookRelay, requestId: string) {
  relay.withdrawn.push(requestId)
  wakeArrivals(relay)
}

function streamedAnswerBody(
  relay: HookRelay,
  requestId: string,
  first: Uint8Array,
) {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller
      relay.streams.set(requestId, controller)
      if (first.byteLength > 0) controller.enqueue(new Uint8Array(first))
    },
    cancel() {
      if (
        controllerRef !== undefined &&
        relay.streams.get(requestId) === controllerRef
      ) {
        relay.streams.delete(requestId)
        askRunnerToWithdraw(relay, requestId)
      }
    },
  })
  return {
    stream,
    discard: () => {
      if (
        controllerRef !== undefined &&
        relay.streams.get(requestId) === controllerRef
      ) {
        relay.streams.delete(requestId)
      }
      try {
        controllerRef?.close()
      } catch {
        // Ignore if already closed or errored.
      }
    },
  }
}

function tooLargeResponse(message: string) {
  return Response.json(
    { type: "error", error: { type: "request_too_large", message } },
    { status: HOOK_REQUEST_TOO_LARGE },
  )
}

type HostServedModelEndpoints = {
  readonly answer: (
    request: Pick<RunnerHostRpcRequest, "method" | "payload">,
  ) => Effect.Effect<
    RunnerRpcResponseResultByMethod[ModelEndpointMethod],
    RunnerError
  >
  readonly close: Effect.Effect<void>
}

function refused(cause: unknown): RunnerError {
  return runnerProtocolError({
    code: "host_rpc_failed",
    message: messageFromUnknown(cause),
    fatal: false,
    retryable: false,
  })
}

export function hostServedModelEndpoints(input: {
  readonly launch: string
  readonly modelEndpointPort: number | undefined
}): Effect.Effect<HostServedModelEndpoints | undefined> {
  const port = input.modelEndpointPort
  const listener = hostModelEndpointOfLaunch({
    port,
    launch: input.launch,
  })
  if (port === undefined || listener === undefined)
    return Effect.succeed(undefined)
  return Effect.gen(function* () {
    const calls = yield* Scope.make()
    const served = new Map<string, Scope.Closeable>()
    const closeEndpoint = (endpointId: string) =>
      Effect.gen(function* () {
        const endpointScope = served.get(endpointId)
        if (endpointScope === undefined) return { closed: false }
        served.delete(endpointId)
        yield* Scope.close(endpointScope, Exit.void)
        return { closed: true }
      })
    const relays = new Map<string, HookRelay>()
    const runHookRequest = yield* FiberSet.makeRuntimePromise().pipe(
      Scope.provide(calls),
    )
    let hookRequests = 0
    const serveHook = Effect.gen(function* () {
      const endpointScope = yield* Scope.make()
      hookEndpointsServed.count += 1
      const endpointId = `hook-endpoint:${port}:${hookEndpointsServed.count}`
      const relay: HookRelay = {
        waiting: [],
        answers: new Map(),
        bodies: new Map(),
        streams: new Map(),
        withdrawn: [],
        arrivals: new Set(),
        open: true,
      }
      const relayed = (request: Request) =>
        Effect.gen(function* () {
          if (!relay.open)
            return new Response(null, { status: HOOK_ENDPOINT_CLOSED })
          const url = new URL(request.url)
          const received = yield* readHookEndpointBody(
            request,
            HOOK_ENDPOINT_BODY_READ_MAX_BYTES,
          )
          const trimmed = modelRequestWithAgedImages({
            body: received,
            contentEncoding: request.headers.get("content-encoding"),
          })
          const body = trimmed ?? received
          if (body.byteLength > HOOK_ENDPOINT_BODY_MAX_BYTES)
            return tooLargeResponse(
              hookRequestTooLargeMessage(HOOK_ENDPOINT_BODY_MAX_BYTES),
            )
          const requestId = `${endpointId}:${++hookRequests}`
          const receivedHeader: [string, string] = [
            HOOK_REQUEST_RECEIVED_BYTES_HEADER,
            String(received.byteLength),
          ]
          const inline = body.byteLength <= HOOK_BODY_PIECE_BYTES
          const relayedRequest = {
            requestId,
            method: request.method,
            target: `${url.pathname}${url.search}`,
            headers: [
              ...[...request.headers].filter(
                ([name]) =>
                  trimmed === undefined ||
                  name.toLowerCase() !== "content-length",
              ),
              receivedHeader,
            ],
            bodyBase64: inline ? Base64.encode(body) : "",
            ...(inline ? {} : { bodyBytes: body.byteLength }),
          }
          const answered = yield* Deferred.make<Response>()
          relay.answers.set(requestId, answered)
          if (!inline) relay.bodies.set(requestId, body)
          relay.waiting.push(relayedRequest)
          wakeArrivals(relay)
          const withdraw = Effect.sync(() => {
            const queued = relay.waiting.findIndex(
              (entry) => entry.requestId === requestId,
            )
            if (queued >= 0) {
              relay.waiting.splice(queued, 1)
              wakeArrivals(relay)
            } else askRunnerToWithdraw(relay, requestId)
            return new Response(null, { status: HOOK_REQUEST_WITHDRAWN })
          })
          return yield* Effect.race(
            Deferred.await(answered),
            clientGone(request).pipe(Effect.andThen(withdraw)),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                relay.answers.delete(requestId)
                relay.bodies.delete(requestId)
              }),
            ),
          )
        }).pipe(
          Effect.catchTag("HookEndpointPayloadError", (cause) =>
            Effect.succeed(
              cause.reason === "too_large"
                ? tooLargeResponse(cause.message)
                : new Response(cause.message, { status: 400 }),
            ),
          ),
        )
      const { baseUrl } = yield* serveLocalEndpointOn({
        listener,
        handle: (request) => runHookRequest(relayed(request)),
      }).pipe(
        Scope.provide(endpointScope),
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Scope.close(endpointScope, Exit.void)
            : Effect.void,
        ),
        Effect.mapError(refused),
      )
      yield* Scope.addFinalizer(
        endpointScope,
        Effect.gen(function* () {
          relay.open = false
          relay.bodies.clear()
          for (const controller of relay.streams.values()) {
            try {
              controller.error(new Error(HOOK_ENDPOINT_CLOSED_MID_ANSWER))
            } catch {
              // Ignore already closed stream controllers.
            }
          }
          relay.streams.clear()
          relays.delete(endpointId)
          wakeArrivals(relay)
          yield* Effect.forEach(
            [...relay.answers.values()],
            (answered) =>
              Deferred.succeed(
                answered,
                new Response(null, { status: HOOK_ENDPOINT_CLOSED }),
              ),
            { discard: true },
          )
        }),
      )
      relays.set(endpointId, relay)
      served.set(endpointId, endpointScope)
      return { endpointId, baseUrl }
    })
    const takeHook = (endpointId: string) =>
      Effect.gen(function* () {
        const relay = relays.get(endpointId)
        if (relay === undefined || !relay.open)
          return { open: false, request: null }
        if (relay.waiting.length === 0 && relay.withdrawn.length === 0) {
          const arrival = Deferred.makeUnsafe<void>()
          relay.arrivals.add(arrival)
          yield* Deferred.await(arrival).pipe(
            Effect.timeoutOption(HOOK_TAKE_REARM),
            Effect.ensuring(
              Effect.sync(() => {
                relay.arrivals.delete(arrival)
              }),
            ),
          )
        }
        const withdrawn = relay.withdrawn.splice(0)
        return {
          open: relay.open,
          request: relay.waiting.shift() ?? null,
          ...(withdrawn.length === 0 ? {} : { withdrawn }),
        }
      })
    const readBodyPiece = (
      piece: RunnerRpcRequestPayloadByMethod["host.hook_endpoint.read_body"],
    ) =>
      Effect.gen(function* () {
        const body = relays.get(piece.endpointId)?.bodies.get(piece.requestId)
        if (body === undefined || piece.offset >= body.byteLength)
          return yield* Effect.fail(
            refused(
              `Hook request ${piece.requestId} has no body left to read at byte ${piece.offset}.`,
            ),
          )
        return {
          bodyBase64: Base64.encode(
            body.subarray(piece.offset, piece.offset + HOOK_BODY_PIECE_BYTES),
          ),
        }
      })
    const answerHook = (
      answer: RunnerRpcRequestPayloadByMethod["host.hook_endpoint.answer"],
    ) =>
      Effect.gen(function* () {
        const answered = relays
          .get(answer.endpointId)
          ?.answers.get(answer.requestId)
        if (answered === undefined || Deferred.isDoneUnsafe(answered))
          return { answered: false }
        let discardStream: (() => void) | undefined
        const response = yield* Effect.gen(function* () {
          const body = yield* Effect.fromResult(
            Base64.decode(answer.bodyBase64),
          ).pipe(Effect.mapError(refused))
          const bodyless = [204, 205, 304].includes(answer.status)
          if (bodyless && (body.byteLength !== 0 || answer.bodyFollows))
            return yield* Effect.fail(
              refused(
                `Hook response status ${answer.status} cannot have a body.`,
              ),
            )
          const relay = relays.get(answer.endpointId)
          return yield* Effect.try({
            try: () => {
              const streamed =
                answer.bodyFollows && relay !== undefined
                  ? streamedAnswerBody(relay, answer.requestId, body)
                  : undefined
              discardStream = streamed?.discard
              return new Response(
                streamed !== undefined
                  ? streamed.stream
                  : body.byteLength === 0
                    ? null
                    : new Uint8Array(body),
                {
                  status: answer.status,
                  headers: answer.headers.map(([name, value]) => [name, value]),
                },
              )
            },
            catch: (cause) => {
              discardStream?.()
              discardStream = undefined
              return refused(cause)
            },
          })
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Effect.sync(() => {
                  discardStream?.()
                  discardStream = undefined
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(
                      answered,
                      new Response(messageFromUnknown(exit.cause), {
                        status: 502,
                      }),
                    ),
                  ),
                )
              : Effect.void,
          ),
        )
        const didAnswer = yield* Deferred.succeed(answered, response)
        if (!didAnswer) {
          discardStream?.()
        }
        return { answered: didAnswer }
      })
    const answerBodyPiece = (
      piece: RunnerRpcRequestPayloadByMethod["host.hook_endpoint.answer_body"],
    ) =>
      Effect.gen(function* () {
        const relay = relays.get(piece.endpointId)
        const controller = relay?.streams.get(piece.requestId)
        if (relay === undefined || controller === undefined)
          return { taken: false }
        const bytes = yield* Effect.fromResult(
          Base64.decode(piece.bodyBase64),
        ).pipe(Effect.mapError(refused))
        return yield* Effect.try({
          try: () => {
            if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes))
            if (piece.end === undefined) return { taken: true }
            if (relay.streams.get(piece.requestId) === controller)
              relay.streams.delete(piece.requestId)
            if (piece.end === "complete") controller.close()
            else controller.error(new Error(HOOK_ANSWER_BROKE_OFF))
            return { taken: true }
          },
          catch: (cause) => {
            if (relay.streams.get(piece.requestId) === controller)
              relay.streams.delete(piece.requestId)
            return refused(cause)
          },
        })
      })
    const decoded = <Method extends ModelEndpointMethod>(
      request: Pick<RunnerHostRpcRequest, "payload">,
      method: Method,
    ) =>
      Effect.try({
        try: () =>
          decodeRunnerRpcRequestPayload({ method, payload: request.payload }),
        catch: refused,
      })
    return {
      answer: (request) => {
        if (request.method === "host.hook_endpoint.serve") return serveHook
        if (request.method === "host.hook_endpoint.take")
          return decoded(request, request.method).pipe(
            Effect.flatMap((payload) => takeHook(payload.endpointId)),
          )
        if (request.method === "host.hook_endpoint.read_body")
          return decoded(request, request.method).pipe(
            Effect.flatMap(readBodyPiece),
          )
        if (request.method === "host.hook_endpoint.answer")
          return decoded(request, request.method).pipe(
            Effect.flatMap(answerHook),
          )
        if (request.method === "host.hook_endpoint.answer_body")
          return decoded(request, request.method).pipe(
            Effect.flatMap(answerBodyPiece),
          )
        if (request.method === "host.hook_endpoint.close")
          return decoded(request, request.method).pipe(
            Effect.flatMap((payload) => closeEndpoint(payload.endpointId)),
          )
        return Effect.fail(
          refused(`${request.method} is not a model endpoint call.`),
        )
      },
      close: Effect.suspend(() =>
        Effect.forEach([...served.keys()], closeEndpoint, { discard: true }),
      ).pipe(Effect.andThen(Scope.close(calls, Exit.void))),
    }
  })
}
