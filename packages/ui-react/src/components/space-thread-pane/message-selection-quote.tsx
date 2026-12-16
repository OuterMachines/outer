import { Icon } from "#components/icon/icon"
import { styles as s0 } from "#components/space-thread-pane/space-thread-pane.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useState } from "react"

export type MessageSelectionQuote = {
  readonly messageId: string
  readonly text: string
}

type HeldSelection = MessageSelectionQuote & {
  readonly top: number
  readonly left: number
}

const MESSAGE = "[data-outer-message-id]"
const MESSAGE_BUBBLE = "[data-outer-message-bubble]"
const MENU_HEIGHT = 40
const MENU_HALF_WIDTH = 56
const EDGE = 8

const elementOf = (node: Node | null) =>
  node === null ? null : node instanceof Element ? node : node.parentElement

const messageIdOf = (node: Node | null) => {
  const element = elementOf(node)
  if (element === null || element.closest(MESSAGE_BUBBLE) === null)
    return undefined
  const messageId =
    element.closest<HTMLElement>(MESSAGE)?.dataset.outerMessageId ?? ""
  return messageId.length === 0 ? undefined : messageId
}

const heldSelectionIn = (
  layer: HTMLElement,
  scroller: HTMLElement,
  sourceOf: (node: Node | null) => string | undefined,
): HeldSelection | undefined => {
  const selection = layer.ownerDocument.getSelection()
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0)
    return undefined
  const text = selection.toString().trim()
  if (text.length === 0) return undefined
  const range = selection.getRangeAt(0)
  const messageId = sourceOf(range.startContainer)
  if (
    messageId === undefined ||
    messageId !== sourceOf(range.endContainer) ||
    !scroller.contains(range.commonAncestorContainer)
  )
    return undefined
  const rects = range.getClientRects()
  const first = rects[0] ?? range.getBoundingClientRect()
  const whole = range.getBoundingClientRect()
  const box = layer.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  const above = first.top - MENU_HEIGHT
  const top =
    above >= view.top + EDGE
      ? above
      : Math.min(whole.bottom + EDGE, view.bottom)
  return {
    messageId,
    text,
    top: top - box.top,
    left: Math.min(
      Math.max(MENU_HALF_WIDTH + EDGE, first.left + first.width / 2 - box.left),
      box.width - MENU_HALF_WIDTH - EDGE,
    ),
  }
}

export function MessageSelectionQuoteMenu({
  scroller,
  label,
  onQuote,
  sourceOf = messageIdOf,
}: {
  readonly scroller: HTMLElement | null
  readonly label: string
  readonly onQuote: (quote: MessageSelectionQuote) => void
  readonly sourceOf?: (node: Node | null) => string | undefined
}) {
  const [held, setHeld] = useState<HeldSelection>()
  const watch = useCallback(
    (layer: HTMLElement | null) => {
      if (layer === null || scroller === null) return undefined
      const owner = layer.ownerDocument
      const hold = () => setHeld(heldSelectionIn(layer, scroller, sourceOf))
      const holdAfterPointer = () => requestAnimationFrame(hold)
      const holdAfterKey = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          setHeld(undefined)
          return
        }
        hold()
      }
      const dropCollapsed = () => {
        const selection = owner.getSelection()
        if (selection === null || selection.isCollapsed) setHeld(undefined)
      }
      const drop = () => setHeld(undefined)
      owner.addEventListener("pointerup", holdAfterPointer)
      owner.addEventListener("keyup", holdAfterKey)
      owner.addEventListener("selectionchange", dropCollapsed)
      scroller.addEventListener("scroll", drop, { passive: true })
      return () => {
        owner.removeEventListener("pointerup", holdAfterPointer)
        owner.removeEventListener("keyup", holdAfterKey)
        owner.removeEventListener("selectionchange", dropCollapsed)
        scroller.removeEventListener("scroll", drop)
      }
    },
    [scroller, sourceOf],
  )
  return (
    <div ref={watch} {...stylex.props(s0.selectionQuoteLayer)}>
      {held === undefined ? null : (
        <button
          type="button"
          data-outer-selection-quote=""
          {...stylex.props(
            p0.button,
            p0.glass,
            p0.glassFloating,
            p0.glassPressable,
            s0.composerPill,
            s0.quoteButton,
            s0.selectionQuoteButton,
            s0.quoteAt(held.top, held.left),
          )}
          onPointerDown={(event) => event.preventDefault()}
          onPointerUp={(event) => event.stopPropagation()}
          onClick={() => {
            window.getSelection()?.removeAllRanges()
            setHeld(undefined)
            onQuote({ messageId: held.messageId, text: held.text })
          }}
        >
          <Icon name="quote" size={14} tone="inherit" />
          {label}
        </button>
      )}
    </div>
  )
}
