import type {
  DesktopClientApplicationActivityChange,
  DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivitySnapshot,
  DesktopClientFocusChange,
  DesktopClientFocusLiveEvent,
  DesktopClientFocusSnapshot,
} from "@outer/client/desktop-shell-contract"
import { Cause, Effect, Exit, Queue, Stream } from "effect"

type WindowEnvironmentEvent =
  | "show"
  | "hide"
  | "minimize"
  | "restore"
  | "focus"
  | "blur"
  | "closed"

const activityWindowEvents: ReadonlyArray<WindowEnvironmentEvent> = [
  "show",
  "hide",
  "minimize",
  "restore",
]

const focusWindowEvents: ReadonlyArray<WindowEnvironmentEvent> = [
  "focus",
  "blur",
]

export interface DesktopClientWindowEnvironmentWindow {
  readonly isDestroyed: () => boolean
  readonly isVisible: () => boolean
  readonly isMinimized: () => boolean
  readonly isFocused: () => boolean
  readonly on: (
    event: WindowEnvironmentEvent,
    listener: () => void,
  ) => DesktopClientWindowEnvironmentWindow
  readonly removeListener: (
    event: WindowEnvironmentEvent,
    listener: () => void,
  ) => DesktopClientWindowEnvironmentWindow
}

export interface DesktopClientWindowEnvironmentActivityEvent {
  readonly generation: number
  readonly event: DesktopClientApplicationActivityLiveEvent
}

export interface DesktopClientWindowEnvironmentFocusEvent {
  readonly generation: number
  readonly event: DesktopClientFocusLiveEvent
}

export interface DesktopClientWindowEnvironmentApi {
  readonly replaceWindow: (
    window: DesktopClientWindowEnvironmentWindow,
  ) => Effect.Effect<void>
  readonly activitySnapshot: (window: DesktopClientWindowEnvironmentWindow) => {
    readonly generation: number
    readonly snapshot: DesktopClientApplicationActivitySnapshot
  }
  readonly focusSnapshot: (window: DesktopClientWindowEnvironmentWindow) => {
    readonly generation: number
    readonly snapshot: DesktopClientFocusSnapshot
  }
  readonly activityChanges: Stream.Stream<DesktopClientWindowEnvironmentActivityEvent>
  readonly focusChanges: Stream.Stream<DesktopClientWindowEnvironmentFocusEvent>
}

class DesktopClientWindowEnvironmentDefect extends Error {
  readonly _tag = "DesktopClientWindowEnvironmentDefect"
}

interface WindowGeneration {
  readonly generation: number
  readonly window: DesktopClientWindowEnvironmentWindow
  readonly listeners: ReadonlyArray<
    readonly [WindowEnvironmentEvent, () => void]
  >
  active: boolean
  activityOpen: boolean
  activitySequence: number
  activityValue: boolean
  focusOpen: boolean
  focusSequence: number
  focusValue: boolean
}

const sequentialCause = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  let combined = causes[0]
  for (const cause of causes.slice(1)) {
    combined = Cause.combine(combined, cause)
  }
  return combined
}

const activityUnavailable = (): DesktopClientApplicationActivityLiveEvent =>
  Object.freeze({ version: 1, _tag: "unavailable", redacted: true })

const focusUnavailable = (): DesktopClientFocusLiveEvent =>
  Object.freeze({ version: 1, _tag: "unavailable", redacted: true })

export const makeDesktopClientWindowEnvironment = Effect.gen(function* () {
  const activityEvents =
    yield* Queue.unbounded<DesktopClientWindowEnvironmentActivityEvent>()
  const focusEvents =
    yield* Queue.unbounded<DesktopClientWindowEnvironmentFocusEvent>()
  const retainedCauses = new Map<"activity" | "focus", Cause.Cause<never>>()
  const retainedCleanupCauses: Array<Cause.Cause<never>> = []
  let current: WindowGeneration | undefined
  let nextGeneration = 0
  let accepting = true

  const offerActivity = (
    generation: WindowGeneration,
    event: DesktopClientApplicationActivityLiveEvent,
  ) => {
    if (
      !Queue.offerUnsafe(
        activityEvents,
        Object.freeze({ generation: generation.generation, event }),
      )
    ) {
      throw new DesktopClientWindowEnvironmentDefect(
        "The Desktop activity source queue closed while its owner was active.",
      )
    }
  }

  const offerFocus = (
    generation: WindowGeneration,
    event: DesktopClientFocusLiveEvent,
  ) => {
    if (
      !Queue.offerUnsafe(
        focusEvents,
        Object.freeze({ generation: generation.generation, event }),
      )
    ) {
      throw new DesktopClientWindowEnvironmentDefect(
        "The Desktop focus source queue closed while its owner was active.",
      )
    }
  }

  const failSignal = (
    generation: WindowGeneration,
    signal: "activity" | "focus",
    cause: unknown,
  ) => {
    if (
      !generation.active ||
      (signal === "activity" && !generation.activityOpen) ||
      (signal === "focus" && !generation.focusOpen)
    )
      return
    if (signal === "activity") generation.activityOpen = false
    else generation.focusOpen = false
    retainedCauses.set(signal, Cause.die(cause))
    if (signal === "activity") offerActivity(generation, activityUnavailable())
    else offerFocus(generation, focusUnavailable())
  }

  const readActivity = (generation: WindowGeneration) =>
    !generation.window.isDestroyed() &&
    generation.window.isVisible() &&
    !generation.window.isMinimized()

  const readFocus = (generation: WindowGeneration) =>
    !generation.window.isDestroyed() && generation.window.isFocused()

  const publishActivity = (generation: WindowGeneration) => {
    if (
      !accepting ||
      !generation.active ||
      !generation.activityOpen ||
      current !== generation
    )
      return
    try {
      const value = readActivity(generation)
      if (value === generation.activityValue) return
      if (generation.activitySequence === Number.MAX_SAFE_INTEGER) {
        throw new DesktopClientWindowEnvironmentDefect(
          "The Desktop activity source exhausted its safe sequence.",
        )
      }
      generation.activitySequence += 1
      generation.activityValue = value
      const change: DesktopClientApplicationActivityChange = Object.freeze({
        version: 1,
        _tag: "change",
        sequence: generation.activitySequence,
        value: Object.freeze({ version: 1, active: value }),
      })
      offerActivity(generation, change)
    } catch (cause) {
      failSignal(generation, "activity", cause)
    }
  }

  const publishFocus = (generation: WindowGeneration) => {
    if (
      !accepting ||
      !generation.active ||
      !generation.focusOpen ||
      current !== generation
    )
      return
    try {
      const value = readFocus(generation)
      if (value === generation.focusValue) return
      if (generation.focusSequence === Number.MAX_SAFE_INTEGER) {
        throw new DesktopClientWindowEnvironmentDefect(
          "The Desktop focus source exhausted its safe sequence.",
        )
      }
      generation.focusSequence += 1
      generation.focusValue = value
      const change: DesktopClientFocusChange = Object.freeze({
        version: 1,
        _tag: "change",
        sequence: generation.focusSequence,
        value: Object.freeze({ version: 1, focused: value }),
      })
      offerFocus(generation, change)
    } catch (cause) {
      failSignal(generation, "focus", cause)
    }
  }

  const closeGenerationUnsafe = (generation: WindowGeneration) => {
    if (!generation.active) return []
    const activityWasOpen = generation.activityOpen
    const focusWasOpen = generation.focusOpen
    generation.active = false
    generation.activityOpen = false
    generation.focusOpen = false
    if (current === generation) current = undefined
    const cleanupCauses: Array<Cause.Cause<never>> = []
    for (const [event, listener] of generation.listeners.toReversed()) {
      try {
        generation.window.removeListener(event, listener)
      } catch (cause) {
        cleanupCauses.push(Cause.die(cause))
      }
    }
    if (activityWasOpen) {
      try {
        offerActivity(generation, activityUnavailable())
      } catch (cause) {
        cleanupCauses.push(Cause.die(cause))
      }
    }
    if (focusWasOpen) {
      try {
        offerFocus(generation, focusUnavailable())
      } catch (cause) {
        cleanupCauses.push(Cause.die(cause))
      }
    }
    return cleanupCauses
  }

  const closeGeneration = (generation: WindowGeneration) =>
    Effect.suspend(() => {
      const causes = closeGenerationUnsafe(generation)
      return causes.length === 0
        ? Effect.void
        : Effect.failCause(sequentialCause(causes))
    })

  const replaceWindow = (window: DesktopClientWindowEnvironmentWindow) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (!accepting) {
          return yield* Effect.die(
            new DesktopClientWindowEnvironmentDefect(
              "The Desktop window environment is closed.",
            ),
          )
        }
        if (current?.window === window && current.active) return undefined
        if (current !== undefined) yield* closeGeneration(current)
        if (nextGeneration === Number.MAX_SAFE_INTEGER) {
          return yield* Effect.die(
            new DesktopClientWindowEnvironmentDefect(
              "The Desktop window environment exhausted its safe generation.",
            ),
          )
        }
        nextGeneration += 1
        const listeners: Array<readonly [WindowEnvironmentEvent, () => void]> =
          []
        const generation: WindowGeneration = {
          generation: nextGeneration,
          window,
          listeners,
          active: true,
          activityOpen: true,
          activitySequence: 0,
          activityValue: false,
          focusOpen: true,
          focusSequence: 0,
          focusValue: false,
        }
        const install = (event: WindowEnvironmentEvent, listener: () => void) =>
          Effect.sync(() => {
            window.on(event, listener)
            listeners.push([event, listener])
          })
        const activityListener = () => publishActivity(generation)
        const focusListener = () => publishFocus(generation)
        const closedListener = () => {
          publishActivity(generation)
          publishFocus(generation)
          const causes = closeGenerationUnsafe(generation)
          if (causes.length > 0) {
            retainedCleanupCauses.push(...causes)
          }
        }
        const installed = yield* Effect.exit(
          Effect.gen(function* () {
            for (const event of activityWindowEvents) {
              yield* install(event, activityListener)
            }
            for (const event of focusWindowEvents) {
              yield* install(event, focusListener)
            }
            yield* install("closed", closedListener)
            generation.activityValue = readActivity(generation)
            generation.focusValue = readFocus(generation)
          }),
        )
        if (Exit.isFailure(installed)) {
          const cleanup = yield* Effect.exit(closeGeneration(generation))
          if (Exit.isFailure(cleanup)) {
            return yield* Effect.failCause(
              Cause.combine(installed.cause, cleanup.cause),
            )
          }
          return yield* Effect.failCause(installed.cause)
        }
        current = generation
        return undefined
      }),
    )

  const requireCurrent = (window: DesktopClientWindowEnvironmentWindow) => {
    const generation = current
    if (
      generation === undefined ||
      generation.window !== window ||
      !generation.active
    ) {
      throw new DesktopClientWindowEnvironmentDefect(
        "The Desktop window environment requires the current window generation.",
      )
    }
    return generation
  }

  yield* Effect.addFinalizer(() =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        accepting = false
        const cleanupCauses: Array<Cause.Cause<never>> = []
        if (current !== undefined) {
          const closed = yield* Effect.exit(closeGeneration(current))
          if (Exit.isFailure(closed)) cleanupCauses.push(closed.cause)
        }
        yield* Queue.shutdown(activityEvents)
        yield* Queue.shutdown(focusEvents)
        const causes = [
          ...retainedCauses.values(),
          ...retainedCleanupCauses,
          ...cleanupCauses,
        ]
        retainedCauses.clear()
        retainedCleanupCauses.length = 0
        if (causes.length > 0) yield* Effect.failCause(sequentialCause(causes))
      }),
    ),
  )

  return Object.freeze({
    replaceWindow,
    activitySnapshot: (window) => {
      const generation = requireCurrent(window)
      if (!generation.activityOpen) {
        throw new DesktopClientWindowEnvironmentDefect(
          "The Desktop application activity source is unavailable.",
        )
      }
      return Object.freeze({
        generation: generation.generation,
        snapshot: Object.freeze({
          version: 1,
          sequence: generation.activitySequence,
          value: Object.freeze({
            version: 1,
            active: generation.activityValue,
          }),
        }),
      })
    },
    focusSnapshot: (window) => {
      const generation = requireCurrent(window)
      if (!generation.focusOpen) {
        throw new DesktopClientWindowEnvironmentDefect(
          "The Desktop focus source is unavailable.",
        )
      }
      return Object.freeze({
        generation: generation.generation,
        snapshot: Object.freeze({
          version: 1,
          sequence: generation.focusSequence,
          value: Object.freeze({
            version: 1,
            focused: generation.focusValue,
          }),
        }),
      })
    },
    activityChanges: Stream.fromQueue(activityEvents),
    focusChanges: Stream.fromQueue(focusEvents),
  } satisfies DesktopClientWindowEnvironmentApi)
})
