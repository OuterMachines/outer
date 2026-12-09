import type { RuntimeExecutableAdmissionInput } from "@outer/services/runtime-executable/admission"
import {
  FRAME_LENGTH_BYTES,
  makeFrameReader,
} from "@outer/process-environment/frame"
import { file as bunFile } from "bun"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"

const MAX_CONTROL_ENVELOPE_BYTES = 128 * 1024

export class RuntimeExecutablePlatformError extends Data.TaggedError(
  "RuntimeExecutablePlatformError",
)<{
  readonly code:
    | "control_descriptor_invalid"
    | "control_descriptor_read_failed"
    | "control_envelope_too_large"
  readonly message: string
}> {}

function controlDescriptorError(
  code: RuntimeExecutablePlatformError["code"],
  message: string,
) {
  return new RuntimeExecutablePlatformError({ code, message })
}

async function readRuntimeExecutableControlFrame(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<RuntimeExecutableAdmissionInput> {
  const frames = makeFrameReader({ maxFrameBytes: MAX_CONTROL_ENVELOPE_BYTES })
  let read = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      throw controlDescriptorError(
        "control_descriptor_read_failed",
        read < FRAME_LENGTH_BYTES
          ? "Internal runtime control descriptor closed before its frame header completed."
          : "Internal runtime control descriptor closed before its frame completed.",
      )
    }
    read += value.byteLength
    const received = frames.push(value)
    if (Result.isFailure(received)) {
      throw controlDescriptorError(
        "control_envelope_too_large",
        `Internal runtime control envelope exceeds ${MAX_CONTROL_ENVELOPE_BYTES} bytes.`,
      )
    }
    const [frame, ...trailing] = received.success
    if (frame === undefined) continue
    if (trailing.length > 0 || frames.pendingBytes() > 0) {
      throw controlDescriptorError(
        "control_descriptor_read_failed",
        "Internal runtime control descriptor contains trailing data after its one admitted frame.",
      )
    }
    return JSON.parse(new TextDecoder().decode(frame.payload))
  }
}

export type RuntimeExecutableControlChannel = {
  readonly input: RuntimeExecutableAdmissionInput
  readonly hostEnded: Effect.Effect<void>
  readonly hostEndedWithoutHoldingProcess: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

function releaseControlReader(reader: ReadableStreamDefaultReader<Uint8Array>) {
  return Effect.sync(() => {
    void reader.cancel().catch(() => undefined)
  })
}

function controlReaderEnded(reader: ReadableStreamDefaultReader<Uint8Array>) {
  return Effect.promise(async () => {
    for (;;) {
      const next = await reader.read().catch(() => ({ done: true }) as const)
      if (next.done) return
    }
  })
}

function descriptorEndWatcherSource(descriptor: number) {
  return [
    `const reader = Bun.file(${descriptor}).stream().getReader()`,
    "for (;;) {",
    "  const next = await reader.read().catch(() => ({ done: true }))",
    "  if (next.done) break",
    "}",
    'postMessage("ended")',
  ].join("\n")
}

function descriptorEndedOffMainLoop(descriptor: number) {
  return Effect.callback<void>((resume) => {
    const source = URL.createObjectURL(
      new Blob([descriptorEndWatcherSource(descriptor)], {
        type: "application/javascript",
      }),
    )
    const watcher = new Worker(source)
    watcher.onmessage = () => resume(Effect.void)
    if ("unref" in watcher && typeof watcher.unref === "function")
      watcher.unref()
    return Effect.sync(() => {
      watcher.terminate()
      URL.revokeObjectURL(source)
    })
  })
}

export function readRuntimeExecutableControlDescriptor(
  descriptor: number,
): Effect.Effect<
  RuntimeExecutableControlChannel,
  RuntimeExecutablePlatformError
> {
  return Effect.gen(function* () {
    if (!Number.isInteger(descriptor) || descriptor < 3) {
      return yield* controlDescriptorError(
        "control_descriptor_invalid",
        "Internal runtime control descriptor must be an inherited descriptor at or above fd 3.",
      )
    }
    const reader = yield* Effect.try({
      try: () => bunFile(descriptor).stream().getReader(),
      catch: (cause) =>
        controlDescriptorError(
          "control_descriptor_read_failed",
          `Internal runtime control descriptor could not be opened: ${String(cause)}`,
        ),
    })
    const input = yield* Effect.tryPromise({
      try: () => readRuntimeExecutableControlFrame(reader),
      catch: (cause) =>
        cause instanceof RuntimeExecutablePlatformError
          ? cause
          : controlDescriptorError(
              "control_descriptor_read_failed",
              `Internal runtime control descriptor could not be read: ${String(cause)}`,
            ),
    }).pipe(Effect.onError(() => releaseControlReader(reader)))
    return {
      input,
      hostEnded: controlReaderEnded(reader),
      hostEndedWithoutHoldingProcess: releaseControlReader(reader).pipe(
        Effect.andThen(descriptorEndedOffMainLoop(descriptor)),
      ),
      release: releaseControlReader(reader),
    }
  })
}
