import { styles as s0 } from "#components/collapse-transition/collapse-transition.stylex"
import * as stylex from "@stylexjs/stylex"
import {
  type AnimationEvent,
  type ReactNode,
  useCallback,
  useState,
} from "react"

/**
 * Slides a sidebar or side panel open and closed. Callers keep passing
 * `undefined` to close: the last content stays mounted through the exit
 * animation and is dropped when it ends. The first mount never animates, so a
 * window that opens with its sidebar already out does not play a reveal.
 */
export function CollapseTransition({
  children,
  side = "start",
  motion = "collapse",
  xstyle,
}: {
  readonly children?: ReactNode
  /** Which edge the content is anchored to while the track collapses. */
  readonly side?: "start" | "end"
  readonly motion?: "collapse" | "fade"
  readonly xstyle?: stylex.StyleXStyles
}) {
  const [retained, setRetained] = useState(children)
  const [entering, setEntering] = useState(false)
  const measureContent = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return undefined
    const track = element.parentElement
    if (track === null) return undefined
    const measure = () => {
      track.style.setProperty(
        "--outer-collapse-width",
        `${element.getBoundingClientRect().width}px`,
      )
    }
    measure()
    if (typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  if (children !== undefined && children !== retained) {
    if (retained === undefined) setEntering(true)
    setRetained(children)
  }
  const closing = children === undefined && retained !== undefined
  // A CSS animation's clock starts at the time of the frame its style was
  // resolved in, and a press is handled inside a frame that has already
  // begun, so the render the press causes would be spent from the slide.
  // Restarting the clock as that frame paints shows every frame of it.
  // Without an animation to wait for (reduced motion, or a DOM that computes
  // no styles) the track settles as soon as it commits.
  const startAnimation = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      const duration = getComputedStyle(element).animationDuration
      if (duration === "" || duration === "0s") {
        if (closing) setRetained(undefined)
        else setEntering(false)
        return undefined
      }
      const frame = requestAnimationFrame(() => {
        const paintedAt = performance.now()
        for (const animation of element.getAnimations()) {
          animation.startTime = paintedAt
        }
      })
      return () => cancelAnimationFrame(frame)
    },
    [closing],
  )
  const settle = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    if (closing) setRetained(undefined)
    else setEntering(false)
  }
  if (children === undefined && retained === undefined) return null
  const animating = closing || entering
  return (
    <div
      {...stylex.props(
        s0.track,
        xstyle,
        side === "end" && s0.trackEnd,
        animating && motion === "collapse" && s0.trackAnimating,
        closing
          ? motion === "fade"
            ? s0.fadingClosed
            : s0.closing
          : entering && (motion === "fade" ? s0.fadingOpen : s0.opening),
      )}
      ref={animating ? startAnimation : undefined}
      onAnimationEnd={animating ? settle : undefined}
      aria-hidden={closing ? true : undefined}
      inert={closing || undefined}
      data-outer-collapse-transition={closing ? "closing" : "open"}
    >
      <div {...stylex.props(s0.cell)} ref={measureContent}>
        {children ?? retained}
      </div>
    </div>
  )
}
