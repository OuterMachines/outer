import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  ReadBuffer,
  serializeMessage,
} from "@modelcontextprotocol/sdk/shared/stdio.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { JobToolResultSchema } from "@outer/gate/contracts/space-resources/job-peer"
import type { PlaceProcess } from "@outer/services/place"
import { Effect, Fiber, Schema } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import type { workerTool } from "#outer/execution-host/declared-tool-catalog"

const invalid = () =>
  jobFailure(
    "invalid_request",
    "The tool returned an invalid or oversized result. Use a declared file for large outputs.",
  )
const validator = new AjvJsonSchemaValidator()
const protocolBudget = 512 * 1024

function connect(process: PlaceProcess) {
  let closed = false
  let phase = "initialization"
  let exit = ""
  let startupCode = ""
  const interrupted = () =>
    jobFailure(
      "interrupted",
      `Tool ${phase} was interrupted${exit}${startupCode}. Review its receipt and effects before retrying.`,
    )
  const close = () => {
    if (closed) return
    closed = true
    transport.onclose?.()
  }
  const transport: Transport = {
    start: () => {
      if (closed) queueMicrotask(() => transport.onclose?.())
      return Promise.resolve()
    },
    send: (message) =>
      Effect.runPromise(
        process.write(new TextEncoder().encode(serializeMessage(message))),
      ),
    close: () =>
      Effect.runPromise(process.stop.pipe(Effect.ignore)).then(close),
  }
  const read = Effect.gen(function* () {
    const buffer = new ReadBuffer()
    let bytes = 0
    for (;;) {
      const frame = yield* process.output.pipe(Effect.mapError(interrupted))
      if (frame.kind === "exit") {
        exit =
          frame.exitCode === null
            ? " without a process exit code"
            : " with process exit code " + frame.exitCode
        if (frame.exitCode !== 0 || frame.exitSignal || frame.jobs)
          return yield* Effect.fail(interrupted())
        return yield* Effect.void
      }
      if (frame.kind === "stderr") {
        if (!startupCode && phase === "initialization") {
          const message = new TextDecoder().decode(
            frame.payload.subarray(0, 4096),
          )
          const code =
            /\b(?:EACCES|ENOENT|EPERM|ERR_MODULE_NOT_FOUND|ENOSPC|EIO|ENOMEM)\b/u.exec(
              message,
            )?.[0]
          if (code) startupCode = " (" + code + ")"
        }
        continue
      }
      bytes += frame.payload.byteLength
      if (bytes > protocolBudget) return yield* Effect.fail(invalid())
      buffer.append(Buffer.from(frame.payload))
      for (;;) {
        const message = yield* Effect.try({
          try: () => buffer.readMessage(),
          catch: invalid,
        })
        if (message === null) break
        transport.onmessage?.(message)
      }
    }
  }).pipe(Effect.ensuring(Effect.sync(close)))
  return {
    transport,
    read,
    interrupted,
    enter: (step: "call" | "shutdown") => {
      phase = step
    },
  }
}

export function executeJobTool(
  process: PlaceProcess,
  tool: Effect.Success<ReturnType<typeof workerTool>>,
  operationId: string,
) {
  return Effect.gen(function* () {
    const { transport, read, interrupted, enter } = connect(process)
    const client = new Client({ name: "outer", version: "1" })
    const reading = yield* Effect.forkScoped(read)
    yield* Effect.tryPromise({
      try: (signal) => client.connect(transport, { signal, timeout: 15000 }),
      catch: interrupted,
    })
    enter("call")
    const answer = yield* Effect.tryPromise({
      try: (signal) =>
        client.callTool(
          {
            name: tool.descriptor.name,
            arguments: tool.args,
            _meta: {
              "outer/call": operationId,
              ...(tool.provider && { "outer/provider": tool.provider }),
              ...(tool.model && { "outer/model": tool.model }),
            },
          },
          undefined,
          { signal },
        ),
      catch: interrupted,
    })
    enter("shutdown")
    yield* process.closeInput.pipe(Effect.mapError(interrupted))
    yield* Fiber.join(reading).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.fail(interrupted()),
      }),
    )
    const result = yield* Schema.decodeUnknownEffect(JobToolResultSchema)({
      ...answer,
      isError: answer.isError ?? false,
    }).pipe(Effect.mapError(invalid))
    const schema = tool.descriptor.outputSchema
    if (schema && !result.isError) {
      const valid = yield* Effect.try({
        try: () =>
          validator.getValidator(schema)(result.structuredContent).valid,
        catch: invalid,
      })
      if (!valid) return yield* Effect.fail(invalid())
    }
    return result
  }).pipe(Effect.scoped, Effect.ensuring(process.stop.pipe(Effect.ignore)))
}
