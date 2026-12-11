import { Deferred, Effect, Queue, Semaphore } from "effect"
import {
  attachExecServerProcess,
  type ExecServerAttach,
  type ExecServerAttachOptions,
  type ExecServerDial,
} from "@outermachines/visor/agent/socket-client"
import { localPlacesStopSilently } from "@outer/services/host-process"
import {
  type PlaceError,
  placeError,
  placeErrorFromVisor,
  type PlaceChannel,
  type PlaceFrame,
} from "@outer/services/place"
import {
  EXEC_WORKER_OUT_OF_MEMORY,
  type ExecWorkerEnd,
  type ExecWorkerLossReport,
} from "#exec-server/worker-loss"

const causeMessageOf = (error: PlaceError) =>
  error.cause instanceof Error && error.cause.message.length > 0
    ? error.cause.message
    : error.message

const endFrame = (
  end: ExecWorkerEnd,
  report: ExecWorkerLossReport | undefined,
) =>
  Effect.gen(function* () {
    const loss =
      report === undefined
        ? end.kind === "unanswered"
          ? { message: end.cause, outOfMemory: false }
          : undefined
        : yield* report(end)
    const exit =
      end.kind === "exited"
        ? {
            payload: new TextEncoder().encode(
              JSON.stringify({
                exitCode: end.exitCode,
                ...(end.exitSignal === undefined
                  ? {}
                  : { exitSignal: end.exitSignal }),
              }),
            ),
          }
        : {}
    return {
      streamId: "lifecycle",
      kind: end.kind === "exited" ? ("end" as const) : ("error" as const),
      ...exit,
      ...(loss === undefined
        ? {}
        : {
            error: {
              code: loss.outOfMemory
                ? EXEC_WORKER_OUT_OF_MEMORY
                : end.kind === "exited"
                  ? "worker_exited"
                  : "worker_unanswered",
              message: loss.message,
            },
          }),
    }
  })

const CHANNEL_QUEUED_BYTES = 4_194_304

export const makeTaskPlaceChannel = (input: {
  readonly target: string | ExecServerDial<PlaceError>
  readonly attach: ExecServerAttach
  readonly options?: ExecServerAttachOptions<PlaceError>
  readonly close: Effect.Effect<void>
  readonly lossReport?: ExecWorkerLossReport
}) =>
  Effect.gen(function* () {
    const frames = yield* Queue.bounded<PlaceFrame>(256)
    const queuedBytes = yield* Semaphore.make(CHANNEL_QUEUED_BYTES)
    const heldBy = (frame: Pick<PlaceFrame, "payload">) =>
      Math.min(frame.payload?.byteLength ?? 0, CHANNEL_QUEUED_BYTES)
    let sequence = 0
    const offer = (frame: Omit<PlaceFrame, "sequence">) =>
      queuedBytes
        .take(heldBy(frame))
        .pipe(
          Effect.andThen(
            Queue.offer(frames, { ...frame, sequence: sequence++ }),
          ),
          Effect.asVoid,
        )
    const process = yield* attachExecServerProcess<PlaceError>(
      input.target,
      input.attach,
      { stopsSilently: localPlacesStopSilently, ...input.options },
    ).pipe(Effect.mapError(placeErrorFromVisor))
    yield* Effect.gen(function* () {
      while (true) {
        const output = yield* process.output
        if (output.kind === "exit")
          return yield* offer(
            yield* endFrame(
              {
                kind: "exited",
                exitCode: output.exitCode,
                exitSignal: output.exitSignal,
              },
              input.lossReport,
            ),
          )
        yield* offer({
          streamId: output.kind,
          kind: "data",
          payload: output.payload,
        })
      }
    }).pipe(
      Effect.mapError(placeErrorFromVisor),
      Effect.catch((error) =>
        endFrame(
          { kind: "unanswered", cause: causeMessageOf(error) },
          error.code === "shutdown" ? undefined : input.lossReport,
        ).pipe(Effect.flatMap(offer)),
      ),
      Effect.forkScoped,
    )
    const stdin = yield* Queue.bounded<Uint8Array>(256)
    const stdinQueuedBytes = yield* Semaphore.make(CHANNEL_QUEUED_BYTES)
    const stdinHeldBy = (payload: Uint8Array) =>
      Math.min(CHANNEL_QUEUED_BYTES, Math.max(1, payload.byteLength))
    const inputFailed = yield* Deferred.make<never, PlaceError>()
    yield* Queue.take(stdin).pipe(
      Effect.flatMap((payload) =>
        process
          .write(payload)
          .pipe(
            Effect.ensuring(stdinQueuedBytes.release(stdinHeldBy(payload))),
          ),
      ),
      Effect.forever,
      Effect.mapError(placeErrorFromVisor),
      Effect.catch((cause: PlaceError) => Deferred.fail(inputFailed, cause)),
      Effect.forkScoped,
    )
    const channel: PlaceChannel = {
      send: (frame) =>
        frame.kind === "data" && frame.streamId === "stdin"
          ? Deferred.isDone(inputFailed).pipe(
              Effect.flatMap((failed) => {
                if (failed) return Deferred.await(inputFailed)
                const payload = frame.payload ?? new Uint8Array()
                const weight = stdinHeldBy(payload)
                return stdinQueuedBytes
                  .take(weight)
                  .pipe(
                    Effect.andThen(
                      Queue.offer(stdin, payload).pipe(
                        Effect.onError(() => stdinQueuedBytes.release(weight)),
                      ),
                    ),
                  )
              }),
              Effect.asVoid,
            )
          : frame.kind === "heartbeat"
            ? Effect.void
            : input.close,
      receive: Queue.take(frames).pipe(
        Effect.tap((frame) => queuedBytes.release(heldBy(frame))),
        Effect.mapError((cause) =>
          placeError({
            code: "transport_failed",
            message: "The place worker channel failed.",
            cause,
          }),
        ),
      ),
      close: () => input.close,
    }
    return channel
  })
