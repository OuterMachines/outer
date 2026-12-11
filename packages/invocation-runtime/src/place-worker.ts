import { answerPlaceFile } from "#runner-host/place-files"
import {
  BOOTSTRAP_RUNNER_TRANSPORT_POLICY,
  decodeRunnerEnvelope,
  decodeRunnerEnvelopeJson,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  type RunnerEnvelope,
} from "@outer/invocation-runtime-protocol"
import { encodeFrame, makeFrameReader } from "@outer/process-environment/frame"
import { Effect, Semaphore, Stream } from "effect"

let replySequence = 0

const replyFrame = (body: {
  readonly kind: "place.filed" | "executor.closed"
  readonly payload: object
}) =>
  Effect.try({
    try: () =>
      encodeFrame(
        new TextEncoder().encode(
          JSON.stringify(
            decodeRunnerEnvelope({
              protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
              envelopeId: `place-worker:${++replySequence}`,
              sentAt: new Date().toISOString(),
              ...body,
            }),
          ),
        ),
      ),
    catch: (cause) =>
      new Error(
        `The place worker could not encode its answer: ${String(cause)}`,
      ),
  })

const written = (bytes: Uint8Array) =>
  Effect.callback<void, Error>((resume) => {
    const cleanup = () => {
      process.stdout.off("drain", onDrain)
      process.stdout.off("error", onError)
      process.stdout.off("close", onClose)
    }
    const onError = (cause?: Error) => {
      cleanup()
      resume(
        Effect.fail(cause ?? new Error("The place worker's output closed.")),
      )
    }
    const onClose = () => {
      cleanup()
      resume(Effect.fail(new Error("The place worker's output closed.")))
    }
    const onDrain = () => {
      cleanup()
      resume(Effect.void)
    }
    if (process.stdout.write(bytes)) return resume(Effect.void)
    process.stdout.once("drain", onDrain)
    process.stdout.once("error", onError)
    process.stdout.once("close", onClose)
  })

const answerOf = (envelope: RunnerEnvelope) => {
  switch (envelope.kind) {
    case "place.file":
      return Effect.promise(() =>
        answerPlaceFile(envelope.payload.operation),
      ).pipe(
        Effect.map((result) => ({
          kind: "place.filed" as const,
          payload: { requestId: envelope.payload.requestId, ...result },
        })),
      )
    case "executor.open":
    case "executor.spare":
      return Effect.succeed({
        kind: "executor.closed" as const,
        payload: { sessionId: envelope.payload.sessionId },
      })
    default:
      return Effect.succeed(undefined)
  }
}

const servePlaceFiles = Effect.gen(function* () {
  const frames = makeFrameReader({
    maxFrameBytes:
      BOOTSTRAP_RUNNER_TRANSPORT_POLICY.maxQueuedBytes.hostToRunner,
  })
  const text = new TextDecoder("utf-8", { fatal: true })
  const output = yield* Semaphore.make(1)
  const serve = (payload: Uint8Array) =>
    Effect.gen(function* () {
      const line = text.decode(payload).trim()
      if (line.length === 0) return
      const envelope = yield* Effect.try({
        try: () => decodeRunnerEnvelopeJson(line),
        catch: (cause) =>
          new Error(
            `The place worker received a frame it cannot read: ${String(cause)}`,
          ),
      })
      const answer = yield* answerOf(envelope)
      if (answer === undefined) return
      yield* output.withPermits(1)(
        replyFrame(answer).pipe(Effect.flatMap(written)),
      )
    })
  yield* Stream.fromReadableStream({
    evaluate: () => Bun.stdin.stream(),
    onError: (cause) =>
      new Error(`The place worker's input failed: ${String(cause)}`),
  }).pipe(
    Stream.runForEach((chunk) =>
      Effect.fromResult(frames.push(chunk)).pipe(
        Effect.flatMap((received) =>
          Effect.forEach(
            received,
            (frame) =>
              Effect.forkDetach(
                serve(frame.payload).pipe(
                  Effect.catch((cause) =>
                    Effect.sync(() =>
                      console.error(`[place-worker] ${cause.message}`),
                    ),
                  ),
                ),
              ),
            { discard: true },
          ),
        ),
      ),
    ),
  )
})

export const main = () => Effect.runPromise(servePlaceFiles)
