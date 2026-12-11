import { styles as s0 } from "#components/message/message.stylex"
import * as stylex from "@stylexjs/stylex"
import {
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  use,
  useCallback,
  useState,
} from "react"
import { ConversationAnchorContext } from "#components/space-thread-pane/conversation-scroller-context"
import {
  MESSAGE_FOLD_FADE_HEIGHT,
  MESSAGE_UNFOLD_EVENT,
} from "#internal/message-fold-reveal"
import { observeResize } from "#internal/observe-resize"

const FOLDED_BODY_HEIGHT = 240
const FOLDS_ABOVE_HEIGHT = 360
const FOLD_TOGGLE_HEIGHT = 28

const longBodies = new Set<string>()
const openedBodies = new Set<string>()

const keep = (
  held: Set<string>,
  messageId: string | undefined,
  on: boolean,
) => {
  if (messageId === undefined) return
  if (on) held.add(messageId)
  else held.delete(messageId)
}

export const foldedMessageBodyHeight = (height: number) =>
  height > FOLDS_ABOVE_HEIGHT ? FOLDED_BODY_HEIGHT + FOLD_TOGGLE_HEIGHT : height

export function MessageFold({
  messageId,
  children,
}: {
  readonly messageId?: string
  readonly children: ReactNode
}) {
  const holdAnchor = use(ConversationAnchorContext)
  const [long, setLong] = useState(
    () => messageId !== undefined && longBodies.has(messageId),
  )
  const [open, setOpen] = useState(
    () => messageId !== undefined && openedBodies.has(messageId),
  )
  const measureBody = useCallback(
    (body: HTMLDivElement | null) => {
      if (body === null) return undefined
      return observeResize(
        body,
        () => {
          const isLong = body.scrollHeight > FOLDS_ABOVE_HEIGHT
          keep(longBodies, messageId, isLong)
          setLong(isLong)
        },
        { sync: true },
      )
    },
    [messageId],
  )
  const listenForUnfold = useCallback(
    (root: HTMLDivElement | null) => {
      if (root === null) return undefined
      const unfold = () => {
        holdAnchor?.(root)
        keep(openedBodies, messageId, true)
        setOpen(true)
      }
      root.addEventListener(MESSAGE_UNFOLD_EVENT, unfold)
      return () => root.removeEventListener(MESSAGE_UNFOLD_EVENT, unfold)
    },
    [holdAnchor, messageId],
  )
  const folded = long && !open
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget
    holdAnchor?.(open ? button : (button.parentElement ?? button))
    keep(openedBodies, messageId, !open)
    setOpen(!open)
  }
  const openForFocus = (event: FocusEvent<HTMLDivElement>) => {
    const shown =
      event.currentTarget.getBoundingClientRect().bottom -
      MESSAGE_FOLD_FADE_HEIGHT
    if (event.target.getBoundingClientRect().top < shown) return
    holdAnchor?.(event.currentTarget)
    keep(openedBodies, messageId, true)
    setOpen(true)
  }
  return (
    <div
      {...stylex.props(s0.fold)}
      ref={listenForUnfold}
      data-outer-message-fold={long ? (folded ? "closed" : "open") : undefined}
    >
      <div
        {...stylex.props(s0.foldWindow, folded && s0.foldWindowClosed)}
        onFocusCapture={folded ? openForFocus : undefined}
      >
        <div {...stylex.props(s0.foldBody)} ref={measureBody}>
          {children}
        </div>
      </div>
      {long ? (
        <button
          {...stylex.props(s0.foldToggle)}
          type="button"
          aria-expanded={open}
          onClick={toggle}
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  )
}
