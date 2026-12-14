import { placeOutputFollowing } from "@outer/gate/contracts/place-call"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import type { ProgramPlaceCallContext } from "@outer/services/execution-surface/runtime"
import { Result } from "effect"
import * as Base64 from "effect/encoding/Base64"

const streamLimit = 16 * 1024 * 1024

function combine(chunks: readonly Uint8Array[], size: number) {
  const output = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

export class ProgramForeground {
  private readonly active = new Set<{ requested: boolean }>()

  steer() {
    for (const command of this.active) command.requested = true
  }

  async follow(input: {
    readonly placeId: string
    readonly processId: string
    readonly command: string
    readonly call: RunnerHostBridgeApi["callPlace"]
    readonly child: RunnerHostBridgeApi["command"]
    readonly context: ProgramPlaceCallContext
  }) {
    const { placeId, processId, command, call, child, context } = input
    const { callId: toolCallId, signal } = context
    const live = { requested: false }
    const parts = {
      stdout: new Array<Uint8Array>(),
      stderr: new Array<Uint8Array>(),
    }
    const earlier: Uint8Array[] = []
    let from = { stdout: 0, stderr: 0 }
    let released = false
    let handoverAllowed = true
    const output = () => ({
      stdout: new TextDecoder().decode(combine(parts.stdout, from.stdout)),
      stderr: new TextDecoder().decode(combine(parts.stderr, from.stderr)),
    })
    this.active.add(live)
    try {
      for (;;) {
        signal.throwIfAborted()
        if (live.requested && handoverAllowed) {
          handoverAllowed = false
          const answer = await child(
            {
              action: "hand_over",
              toolCallId,
              placeId,
              processId,
              command,
              title: "Workspace command",
              earlier: Base64.encode(
                combine(earlier, from.stdout + from.stderr),
              ),
              stdoutFrom: from.stdout,
              stderrFrom: from.stderr,
            },
            { signal: AbortSignal.timeout(15_000) },
          )
          if (answer.ok && "taskId" in answer) {
            released = true
            if (signal.aborted) {
              await child(
                { action: "stop", taskId: answer.taskId, toolCallId },
                { signal: AbortSignal.timeout(5_000) },
              )
              signal.throwIfAborted()
            }
            return {
              ...output(),
              exitCode: null,
              taskId: answer.taskId,
              key: "command:" + toolCallId,
              state: "running" as const,
              message:
                "The command is already running in a child Task. Use wait(handle) for its result or cancel(handle) to stop it.",
            }
          }
          signal.throwIfAborted()
        }
        const reply = await call(
          {
            placeId,
            toolName: "run",
            toolCallId: toolCallId + ":output",
            operation: {
              kind: "process.output",
              processId,
              from,
              waitMs: handoverAllowed ? 500 : 30_000,
            },
          },
          { signal },
        )
        if (!reply.ok || reply.answer.kind !== "process.output")
          throw new Error("Command output unavailable.")
        const { output: pieces, exit, notes } = reply.answer
        const next = placeOutputFollowing(from, pieces)
        if (!next.ok) throw new Error(next.reason)
        for (const piece of pieces) {
          const decoded = Base64.decode(piece.data)
          if (Result.isFailure(decoded))
            throw new Error("Command output was incomplete.")
          if (next.reached[piece.stream] <= streamLimit) {
            parts[piece.stream].push(decoded.success)
            earlier.push(decoded.success)
          } else handoverAllowed = false
        }
        from = next.reached
        if (exit === null) continue
        released = true
        if (from.stdout > streamLimit || from.stderr > streamLimit) {
          return { exceeded: true as const }
        }
        const done = output()
        if (notes) done.stderr += (done.stderr ? "\n" : "") + notes
        return {
          ...done,
          exitCode: exit.exitCode,
          ...(exit.cwd === undefined ? {} : { cwd: exit.cwd }),
        }
      }
    } finally {
      this.active.delete(live)
      if (!released) {
        await call(
          {
            placeId,
            toolName: "run",
            toolCallId: toolCallId + ":stop",
            operation: { kind: "process.stop", processId },
          },
          { signal: AbortSignal.timeout(5_000), outlivesTurn: true },
        )
      }
    }
  }
}
