import { Deferred, Effect, Schedule, type Scope } from "effect"
import { useCallback, useRef, useState } from "react"

export type ComposerRecordedAudio = {
  readonly bytes: Uint8Array
  readonly mimeType: string
}

export type ComposerRecordingDevice = {
  readonly start: Effect.Effect<void, Error>
  readonly level: Effect.Effect<number, Error>
  readonly finish: Effect.Effect<ComposerRecordedAudio, Error>
}

export type ComposerRecordingPlatform = {
  readonly open: (
    stopped: Deferred.Deferred<void>,
  ) => Effect.Effect<ComposerRecordingDevice | undefined, Error, Scope.Scope>
}

export const recordComposerAudio = (
  platform: ComposerRecordingPlatform,
  stopped: Deferred.Deferred<void>,
  onReady: () => void,
  onLevel: (level: number) => void,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const device = yield* platform.open(stopped)
      if (device === undefined || (yield* Deferred.isDone(stopped)))
        return undefined
      yield* device.start
      onReady()
      yield* device.level.pipe(
        Effect.tap((level) => Effect.sync(() => onLevel(level))),
        Effect.repeat(Schedule.fixed("50 millis")),
        Effect.raceFirst(Deferred.await(stopped)),
        Effect.raceFirst(Effect.sleep("5 minutes")),
      )
      return yield* device.finish
    }),
  )

export function useComposerRecording(
  platform: ComposerRecordingPlatform,
  onAudio?: (audio: ComposerRecordedAudio) => void,
) {
  const [phase, setPhase] = useState<
    "idle" | "starting" | "recording" | "stopping"
  >("idle")
  const levels = useRef<ReadonlyArray<number>>([])
  const readLevels = useCallback(() => levels.current, [])
  const [error, setError] = useState<string>()
  const [audio, setAudio] = useState<ComposerRecordedAudio>()
  const session = useRef<
    | { readonly stopped: Deferred.Deferred<void>; discarded: boolean }
    | undefined
  >(undefined)
  const mounted = useRef(true)
  const onAudioRef = useRef(onAudio)
  onAudioRef.current = onAudio

  const mount = useCallback(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (session.current)
        Effect.runSync(Deferred.succeed(session.current.stopped, undefined))
    }
  }, [])

  const stop = useCallback(() => {
    const current = session.current
    if (!current) return
    setPhase("stopping")
    Effect.runSync(Deferred.succeed(current.stopped, undefined))
  }, [])

  const cancel = useCallback(() => {
    const current = session.current
    if (!current) return
    current.discarded = true
    session.current = undefined
    levels.current = []
    setPhase("idle")
    Effect.runSync(Deferred.succeed(current.stopped, undefined))
  }, [])

  const start = () => {
    if (session.current) return
    const stopped = Deferred.makeUnsafe<void>()
    const current = { stopped, discarded: false }
    session.current = current
    setError(undefined)
    setAudio(undefined)
    levels.current = []
    setPhase("starting")
    Effect.runFork(
      recordComposerAudio(
        platform,
        stopped,
        () => {
          if (mounted.current && !Deferred.isDoneUnsafe(stopped))
            setPhase("recording")
        },
        (level) => {
          if (mounted.current && !Deferred.isDoneUnsafe(stopped))
            levels.current = [
              ...levels.current.slice(-127),
              Math.max(0, Math.min(1, level)),
            ]
        },
      ).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (!mounted.current || current.discarded) return
            setAudio(result)
            if (result) onAudioRef.current?.(result)
          }),
        ),
        Effect.catch((failure) =>
          Effect.sync(() => {
            if (mounted.current && !current.discarded) setError(failure.message)
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (session.current !== current) return
            session.current = undefined
            if (mounted.current) setPhase("idle")
          }),
        ),
      ),
    )
  }

  return {
    active: phase !== "idle",
    phase,
    readLevels,
    error,
    audio,
    start,
    stop,
    cancel,
    mount,
  }
}
