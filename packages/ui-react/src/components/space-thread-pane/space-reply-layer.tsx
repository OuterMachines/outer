import {
  observeConversationGrowth,
  stopConversationScroll,
  prefersReducedMotion as reducedMotion,
} from "#components/space-thread-pane/conversation-motion"
import { styles as s } from "#components/space-thread-pane/space-reply-layer.stylex"
import { IconButton } from "#components/icon-button/icon-button"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState, type ReactNode } from "react"

export interface SpaceReplyThread {
  readonly id: string
  readonly messages: ReadonlyArray<{
    readonly id: string
    readonly content: ReactNode
  }>
  readonly footer?: ReactNode
  readonly typing?: boolean
  readonly onClose: () => void
}

const springFrames = (
  x: number,
  y: number,
  closing: boolean,
  located: boolean,
  startX = 0,
  startY = 0,
) =>
  Array.from({ length: 41 }, (_, index) => {
    const time = index / 40
    const progress =
      index === 40 ? 1 : 1 - (1 + 10 * time) * Math.exp(-10 * time)
    const horizontal = closing
      ? startX + (x - startX) * progress
      : x * (1 - progress)
    const vertical = closing
      ? startY + (y - startY) * progress
      : y * (1 - progress)
    return {
      transform: `translate(${horizontal}px, ${vertical}px)`,
      opacity: located ? 1 : closing ? 1 - time : time,
      offset: time,
    }
  })

export function SpaceReplyLayer({
  thread,
  source,
  composerHeight,
}: {
  readonly thread: SpaceReplyThread
  readonly source: HTMLDivElement | null
  readonly composerHeight: number
}) {
  const backdrop = useRef<HTMLButtonElement>(null)
  const hidden = useRef(new Map<HTMLElement, string>())
  const entered = useRef(new Set<string>())
  const revealed = useRef(false)
  const closingStarted = useRef(false)
  const animations = useRef(new Set<Animation>())
  const [closing, setClosing] = useState(false)
  const close = useCallback(() => setClosing(true), [])
  const observeLayer = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      const scroll = element.querySelector<HTMLElement>(
        '[aria-label="Reply thread"]',
      )
      const content = element.querySelector<HTMLElement>(
        '[aria-label="Thread messages"]',
      )
      let following = true
      const stopFollowing = () => {
        following = false
        if (scroll !== null) stopConversationScroll(scroll)
      }
      const wheel = (event: WheelEvent) => {
        if (event.deltaY < 0) stopFollowing()
      }
      const key = (event: KeyboardEvent) => {
        if (["ArrowUp", "PageUp", "Home"].includes(event.key)) stopFollowing()
      }
      const settle = () => {
        if (scroll !== null && scroll.scrollTop >= -1) following = true
      }
      const stopGrowth =
        scroll !== null && content !== null
          ? observeConversationGrowth(content, scroll, () => following)
          : undefined
      scroll?.addEventListener("wheel", wheel, { passive: true })
      scroll?.addEventListener("touchmove", stopFollowing, { passive: true })
      scroll?.addEventListener("keydown", key)
      scroll?.addEventListener("scroll", settle)
      const pane = element.parentElement
      pane?.querySelector("textarea")?.focus({ preventScroll: true })
      const escape = (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.isComposing
        )
          return
        if (
          Array.from(
            document.querySelectorAll(
              '[role="dialog"], [role="menu"], [popover]:popover-open',
            ),
          ).some(
            (element) =>
              element.getBoundingClientRect().width > 0 &&
              element.getBoundingClientRect().height > 0 &&
              getComputedStyle(element).visibility === "visible" &&
              getComputedStyle(element).display !== "none",
          )
        )
          return
        event.preventDefault()
        close()
      }
      window.addEventListener("keydown", escape)
      const originals = hidden.current
      const running = animations.current
      const arrivals = entered.current
      return () => {
        window.removeEventListener("keydown", escape)
        stopGrowth?.()
        scroll?.removeEventListener("wheel", wheel)
        scroll?.removeEventListener("touchmove", stopFollowing)
        scroll?.removeEventListener("keydown", key)
        scroll?.removeEventListener("scroll", settle)
        if (scroll !== null) stopConversationScroll(scroll)
        for (const animation of running) animation.cancel()
        for (const [element, visibility] of originals)
          element.style.visibility = visibility
        originals.clear()
        running.clear()
        arrivals.clear()
        revealed.current = false
        closingStarted.current = false
        pane?.querySelector("textarea")?.focus({ preventScroll: true })
      }
    },
    [close],
  )
  const animateMessages = useCallback(
    (surface: HTMLDivElement | null) => {
      if (surface === null || source === null || closingStarted.current)
        return undefined
      if (closing) closingStarted.current = true
      const originals = new Map(
        Array.from(
          source.querySelectorAll<HTMLElement>("[data-outer-message-id]"),
        ).map((element) => [element.dataset.outerMessageId, element]),
      )
      const bounds = source.getBoundingClientRect()
      const duration = reducedMotion() ? 0 : 380
      const moving: Animation[] = []
      const opening = entered.current.size === 0
      for (const row of surface.querySelectorAll<HTMLElement>(
        "[data-outer-reply-message]",
      )) {
        const id = row.dataset.outerReplyMessage
        if (id === undefined) continue
        const original = originals.get(id)
        if (original !== undefined) {
          if (!hidden.current.has(original))
            hidden.current.set(original, original.style.visibility)
          original.style.visibility = "hidden"
        }
        if (!closing && entered.current.has(id)) continue
        entered.current.add(id)
        const destination = original
          ?.querySelector("[data-outer-message-bubble]")
          ?.getBoundingClientRect()
        const bubble = row.querySelector("[data-outer-message-bubble]") ?? row
        const current = bubble.getBoundingClientRect()
        const located =
          (opening || closing) &&
          destination !== undefined &&
          destination.bottom > bounds.top + 60 &&
          destination.top < bounds.bottom - composerHeight - 24
        for (const animation of row.getAnimations()) animation.cancel()
        const resting = bubble.getBoundingClientRect()
        const x = located ? destination.x - resting.x : 0
        const y = located ? destination.y - resting.y : 28
        const frames = springFrames(
          x,
          y,
          closing,
          located,
          current.x - resting.x,
          current.y - resting.y,
        )
        const animation = row.animate(frames, {
          duration,
          easing: "linear",
          fill: "both",
        })
        animations.current.add(animation)
        moving.push(animation)
      }
      if (backdrop.current !== null && (closing || !revealed.current)) {
        revealed.current = true
        const animation = backdrop.current.animate(
          [{ opacity: closing ? 1 : 0 }, { opacity: closing ? 0 : 1 }],
          { duration, easing: "ease-out", fill: "both" },
        )
        animations.current.add(animation)
        moving.push(animation)
      }
      if (!closing) {
        for (const animation of moving)
          animation.onfinish = () => {
            animation.cancel()
            animations.current.delete(animation)
          }
      }
      if (closing) {
        if (moving.length === 0 || duration === 0) {
          thread.onClose()
          return undefined
        }
        let closed = false
        let disposed = false
        let remaining = moving.length
        const finishClose = () => {
          if (closed || disposed) return
          closed = true
          clearTimeout(fallbackTimer)
          thread.onClose()
        }
        const fallbackTimer = setTimeout(finishClose, duration + 120)
        const onSettled = () => {
          remaining -= 1
          if (remaining <= 0) finishClose()
        }
        for (const animation of moving) {
          animation.onfinish = onSettled
          animation.oncancel = onSettled
        }
        return () => {
          disposed = true
          clearTimeout(fallbackTimer)
        }
      }
      return undefined
    },
    [thread.messages, thread.onClose, closing, source, composerHeight],
  )
  return (
    <div
      {...stylex.props(s.layer)}
      ref={observeLayer}
      data-outer-reply-layer={closing ? "closing" : "open"}
    >
      <button
        {...stylex.props(s.backdrop)}
        ref={backdrop}
        type="button"
        aria-label="Dismiss reply thread"
        tabIndex={-1}
        onClick={close}
      />
      <div {...stylex.props(s.close)}>
        <IconButton
          icon="close"
          label="Close thread"
          onPress={close}
          round
          material
        />
      </div>
      <div
        {...stylex.props(
          s.scroll,
          s.bottom(composerHeight + (thread.typing ? 28 : 40)),
        )}
        ref={animateMessages}
        role="region"
        aria-label="Reply thread"
        onClick={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest(
              '[data-outer-message-bubble], button, a, input, textarea, select, [role="button"], [role="menu"], [role="dialog"]',
            ) === null
          )
            close()
        }}
      >
        <div
          {...stylex.props(s.content)}
          role="log"
          aria-live="polite"
          aria-label="Thread messages"
        >
          {thread.messages.map((message) => (
            <div
              key={message.id}
              {...stylex.props(s.message)}
              data-outer-reply-message={message.id}
            >
              {message.content}
            </div>
          ))}
          {thread.footer === undefined ? null : (
            <div {...stylex.props(s.footer)}>{thread.footer}</div>
          )}
        </div>
      </div>
    </div>
  )
}
