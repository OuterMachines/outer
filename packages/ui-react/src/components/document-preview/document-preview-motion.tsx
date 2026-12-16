import { prefersReducedMotion } from "#components/space-thread-pane/conversation-motion"
import { Duration, Effect, Fiber } from "effect"

const OPEN_MS = 220
const CLOSE_MS = 160
const FADE_MS = 120
const CLOSE_GRACE_MS = 100
const OPEN_EASING = "cubic-bezier(0.2, 0, 0, 1)"
const CLOSE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)"
const RESTING = "translate(0px, 0px) scale(1, 1)"
const NEARBY = "translate(0px, 0px) scale(0.96, 0.96)"
const CONTENT_SELECTOR = "[data-outer-document-content]"

const OPEN_WAIT_FRAMES = 6

const nextFrame = Effect.callback<void>((resume) => {
  const id = requestAnimationFrame(() => resume(Effect.void))
  return Effect.sync(() => cancelAnimationFrame(id))
})

const live = new WeakMap<HTMLElement, number>()

const hold = (origin: HTMLElement) => {
  live.set(origin, (live.get(origin) ?? 0) + 1)
  origin.style.visibility = "hidden"
}

const letGo = (origin: HTMLElement) => {
  const remaining = (live.get(origin) ?? 1) - 1
  if (remaining > 0) {
    live.set(origin, remaining)
    return
  }
  live.delete(origin)
  origin.style.visibility = ""
}

const collapsed = (dialog: HTMLDialogElement, origin: HTMLElement) => {
  const to = dialog.getBoundingClientRect()
  const from = origin.getBoundingClientRect()
  if (to.width < 2 || to.height < 2 || from.width < 2 || from.height < 2)
    return undefined
  return `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`
}

const visible = (element: HTMLElement) => {
  if (!element.isConnected) return false
  const rect = element.getBoundingClientRect()
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  )
}

const settled = (animations: ReadonlyArray<Animation>, duration: number) =>
  Effect.all(
    animations.map((animation) =>
      Effect.tryPromise(() => animation.finished).pipe(Effect.ignore),
    ),
    { concurrency: "unbounded", discard: true },
  ).pipe(
    Effect.raceFirst(Effect.sleep(Duration.millis(duration + CLOSE_GRACE_MS))),
  )

export interface DocumentPreviewMotion {
  readonly close: (done: () => void) => void
  readonly release: () => void
}

interface AttachedMotion extends DocumentPreviewMotion {
  readonly keep: () => void
}

const attached = new WeakMap<HTMLDialogElement, AttachedMotion>()

export const attachDocumentPreviewMotion = (
  dialog: HTMLDialogElement,
  origin: HTMLElement | undefined,
): DocumentPreviewMotion => {
  const existing = attached.get(dialog)
  if (existing !== undefined) {
    existing.keep()
    return existing
  }
  const motion = startDocumentPreviewMotion(dialog, origin)
  attached.set(dialog, motion)
  return motion
}

const startDocumentPreviewMotion = (
  dialog: HTMLDialogElement,
  origin: HTMLElement | undefined,
): AttachedMotion => {
  const reduced = prefersReducedMotion()
  const content = () => dialog.querySelector<HTMLElement>(CONTENT_SELECTOR)
  const returning = origin !== undefined && (live.get(origin) ?? 0) > 0
  let closing = false
  let held = origin !== undefined
  let pendingRelease: number | undefined
  dialog.style.animation = "none"
  if (origin !== undefined) hold(origin)
  const backdrop = (
    from: number,
    to: number,
    duration: number,
    fill: FillMode = "none",
  ) =>
    dialog.animate([{ opacity: from }, { opacity: to }], {
      duration,
      easing: "ease-out",
      fill,
      pseudoElement: "::backdrop",
    })
  const begin = () => {
    if (returning || closing) return
    if (reduced) {
      dialog.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS })
      backdrop(0, 1, FADE_MS)
      return
    }
    const start =
      origin !== undefined && visible(origin)
        ? collapsed(dialog, origin)
        : undefined
    dialog.animate(
      start === undefined
        ? [
            { opacity: 0, transform: NEARBY },
            { opacity: 1, transform: RESTING },
          ]
        : [
            { transform: start, transformOrigin: "top left" },
            { transform: RESTING, transformOrigin: "top left" },
          ],
      { duration: OPEN_MS, easing: OPEN_EASING },
    )
    content()?.animate([{ opacity: 0 }, { opacity: 0.2 }, { opacity: 1 }], {
      duration: OPEN_MS,
      easing: "ease-out",
    })
    backdrop(0, 1, OPEN_MS)
  }
  const opening = Effect.runFork(
    Effect.gen(function* () {
      for (let frame = 0; frame < OPEN_WAIT_FRAMES && !dialog.open; frame++)
        yield* nextFrame
      yield* Effect.sync(begin)
    }),
  )
  const release = () => {
    if (origin === undefined || !held) return
    held = false
    letGo(origin)
  }
  return {
    close: (done) => {
      if (closing) return
      closing = true
      Effect.runFork(Fiber.interrupt(opening))
      const finish = () => {
        release()
        done()
      }
      if (reduced) {
        const fades = [
          dialog.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: FADE_MS,
            fill: "both",
          }),
          backdrop(1, 0, FADE_MS, "both"),
        ]
        Effect.runFork(
          settled(fades, FADE_MS).pipe(Effect.andThen(Effect.sync(finish))),
        )
        return
      }
      const end =
        origin !== undefined && visible(origin)
          ? collapsed(dialog, origin)
          : undefined
      const animations = [
        dialog.animate(
          end === undefined
            ? [
                { opacity: 1, transform: RESTING },
                { opacity: 0, transform: NEARBY },
              ]
            : [
                { transform: RESTING, transformOrigin: "top left" },
                { transform: end, transformOrigin: "top left" },
              ],
          { duration: CLOSE_MS, easing: CLOSE_EASING, fill: "both" },
        ),
        backdrop(1, 0, CLOSE_MS, "both"),
      ]
      const inner = content()
      if (inner !== null)
        animations.push(
          inner.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: CLOSE_MS * 0.6,
            easing: "ease-in",
            fill: "both",
          }),
        )
      Effect.runFork(
        settled(animations, CLOSE_MS).pipe(Effect.andThen(Effect.sync(finish))),
      )
    },
    keep: () => {
      if (pendingRelease === undefined) return
      cancelAnimationFrame(pendingRelease)
      pendingRelease = undefined
    },
    release: () => {
      if (pendingRelease !== undefined) return
      pendingRelease = requestAnimationFrame(() => {
        pendingRelease = undefined
        attached.delete(dialog)
        Effect.runFork(Fiber.interrupt(opening))
        release()
      })
    },
  }
}
