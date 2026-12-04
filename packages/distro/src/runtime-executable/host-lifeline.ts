import { endProcessGroup } from "@outer/process-environment/process-group"
import { endDescendants } from "@outer/process-environment/process-tree"
import * as Effect from "effect/Effect"
import type { RuntimeExecutableControlChannel } from "#outer/runtime-executable/control-descriptor"

const HOST_GONE_EXIT_STATUS = 129

const exitAfterSweep = process.exit.bind(process)

const endOwnProcessGroup = Effect.suspend(() =>
  process.pid > 1 ? endProcessGroup(process.pid) : Effect.void,
)

const endWithHost = endDescendants.pipe(
  Effect.andThen(endOwnProcessGroup),
  Effect.ensuring(
    Effect.sync(() => {
      exitAfterSweep(HOST_GONE_EXIT_STATUS)
    }),
  ),
)

const processSignals: NodeJS.EventEmitter = process

const STOP_SIGNALS: ReadonlyArray<NodeJS.Signals> = [
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
]

type StopRequest = {
  readonly signal: NodeJS.Signals
  readonly handledElsewhere: boolean
}

const stopRequested = Effect.callback<StopRequest>((resume) => {
  const listeners = STOP_SIGNALS.map((signal) => {
    const listener = () => {
      for (const [name, registered] of listeners)
        processSignals.removeListener(name, registered)
      resume(
        Effect.succeed({
          signal,
          handledElsewhere: process.listenerCount(signal) > 0,
        }),
      )
    }
    return [signal, listener] as const
  })
  for (const [name, listener] of listeners) process.on(name, listener)
  return Effect.sync(() => {
    for (const [name, listener] of listeners)
      processSignals.removeListener(name, listener)
  })
})

const endOnStop = stopRequested.pipe(
  Effect.flatMap(({ signal, handledElsewhere }) =>
    handledElsewhere
      ? Effect.void
      : endDescendants.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              process.kill(process.pid, signal)
            }),
          ),
        ),
  ),
)

export function holdHostLifeline(
  channel: RuntimeExecutableControlChannel,
  lifetime: "serves-until-stopped" | "ends-on-its-own",
) {
  const hostEnded =
    lifetime === "ends-on-its-own"
      ? channel.hostEndedWithoutHoldingProcess
      : channel.hostEnded
  return Effect.all(
    [
      hostEnded.pipe(Effect.andThen(endWithHost), Effect.forkDetach),
      Effect.forkDetach(endOnStop),
    ],
    { discard: true },
  )
}
