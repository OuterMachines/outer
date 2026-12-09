import { Duration, Effect, Ref, Schedule } from "effect"

export const QUIET_BEFORE_CODE_RELEASE = Duration.minutes(5)
const QUIET_CHECK = Duration.seconds(30)
const QUIET_CPU_SHARE = 0.02
const WORK_BEFORE_NEXT_RELEASE = Duration.seconds(3)
const CHECKS_AFTER_RELEASE_NOT_COUNTED = 2

const processCpuMillis = () => {
  const used = process.cpuUsage()
  return (used.user + used.system) / 1000
}

export function releaseCodeWhenQuiet(quietFor: Duration.Duration) {
  return Effect.gen(function* () {
    const checkMillis = Duration.toMillis(QUIET_CHECK)
    const quietChecksNeeded = Math.max(
      1,
      Math.ceil(Duration.toMillis(quietFor) / checkMillis),
    )
    const state = yield* Ref.make({
      cpuMillis: processCpuMillis(),
      quietChecks: 0,
      workSinceRelease: Number.POSITIVE_INFINITY,
      settlingChecks: 0,
    })
    const check = Effect.gen(function* () {
      const now = processCpuMillis()
      const release = yield* Ref.modify(state, (held) => {
        const used = now - held.cpuMillis
        const quiet = used < checkMillis * QUIET_CPU_SHARE
        const quietChecks = quiet ? held.quietChecks + 1 : 0
        const working = held.settlingChecks === 0 && !quiet
        const workSinceRelease = held.workSinceRelease + (working ? used : 0)
        const due =
          quietChecks >= quietChecksNeeded &&
          workSinceRelease >= Duration.toMillis(WORK_BEFORE_NEXT_RELEASE)
        return [
          due,
          due
            ? {
                cpuMillis: now,
                quietChecks: 0,
                workSinceRelease: 0,
                settlingChecks: CHECKS_AFTER_RELEASE_NOT_COUNTED,
              }
            : {
                cpuMillis: now,
                quietChecks,
                workSinceRelease,
                settlingChecks: Math.max(0, held.settlingChecks - 1),
              },
        ] as const
      })
      if (!release) return
      yield* Effect.sync(() => Bun.shrink())
      yield* Effect.logInfo(
        "The Gateway was quiet, so it released the code it compiled while busy.",
      )
    })
    yield* check.pipe(
      Effect.repeat(Schedule.spaced(QUIET_CHECK)),
      Effect.forkScoped,
    )
  })
}
