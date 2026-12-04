import type { RunnerTransportApi } from "#runner-channel"

export function startRunnerHeartbeat(input: {
  readonly intervalMs: number
  readonly runnerChannel: Pick<RunnerTransportApi, "emitHeartbeat">
  readonly onError?: (error: Error) => void
}): () => void {
  if (!Number.isSafeInteger(input.intervalMs) || input.intervalMs <= 0) {
    throw new Error(
      `Runner heartbeat interval must be a positive safe integer, received ${input.intervalMs}.`,
    )
  }

  const emit = () => {
    void input.runnerChannel
      .emitHeartbeat({
        heartbeatAt: new Date().toISOString(),
      })
      .catch((cause) =>
        input.onError?.(
          cause instanceof Error
            ? cause
            : new Error("Runner heartbeat emission failed.", { cause }),
        ),
      )
  }

  emit()
  const timer = setInterval(emit, input.intervalMs)
  timer.unref?.()
  return () => {
    clearInterval(timer)
  }
}
