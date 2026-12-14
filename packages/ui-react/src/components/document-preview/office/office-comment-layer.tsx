import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState, type FormEvent } from "react"
import { Icon } from "#components/icon/icon"
import { styles as browser } from "#components/document-preview/browser-preview.stylex"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import type { OfficeCommentTarget } from "#internal/office-preview/office-comment"

type Box = {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

type Measured = {
  readonly hover: Box | undefined
  readonly target: Box | undefined
  readonly width: number
  readonly height: number
}

const POPOVER_HEIGHT = 44
const POPOVER_GAP = 10
const POPOVER_INSET = 12

const relativeBox = (origin: DOMRect, rect: DOMRect | undefined) =>
  rect === undefined
    ? undefined
    : {
        left: Math.round(rect.left - origin.left),
        top: Math.round(rect.top - origin.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }

const sameBox = (a: Box | undefined, b: Box | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height)

const popoverPosition = (box: Box, width: number, height: number) => {
  const popoverWidth = Math.min(320, Math.max(220, width - POPOVER_INSET * 2))
  const maxLeft = Math.max(POPOVER_INSET, width - popoverWidth - POPOVER_INSET)
  const left = Math.max(
    POPOVER_INSET,
    Math.min(maxLeft, box.left + box.width / 2 - popoverWidth / 2),
  )
  const below = box.top + box.height + POPOVER_GAP
  const above = box.top - POPOVER_HEIGHT - POPOVER_GAP
  const top =
    below + POPOVER_HEIGHT <= height - POPOVER_INSET
      ? Math.max(POPOVER_INSET, below)
      : above >= POPOVER_INSET
        ? above
        : Math.max(POPOVER_INSET, height - POPOVER_HEIGHT - POPOVER_INSET)
  return { left, top }
}

export function OfficeCommentLayer({
  hover,
  target,
  onSubmit,
  onExit,
}: {
  readonly hover: OfficeCommentTarget | undefined
  readonly target: OfficeCommentTarget | undefined
  readonly onSubmit: (target: OfficeCommentTarget, text: string) => void
  readonly onExit: () => void
}) {
  const [measured, setMeasured] = useState<Measured>({
    hover: undefined,
    target: undefined,
    width: 0,
    height: 0,
  })
  const [draft, setDraft] = useState<{
    readonly targetId: string | undefined
    readonly value: string
  }>({ targetId: undefined, value: "" })

  const exitRef = useRef(onExit)
  exitRef.current = onExit
  const attachLayer = useCallback(
    (layer: HTMLDivElement | null) => {
      if (!layer) return undefined
      const view = layer.ownerDocument.defaultView
      const exitOnEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        exitRef.current()
      }
      view?.addEventListener("keydown", exitOnEscape, true)
      const removeEscape = () =>
        view?.removeEventListener("keydown", exitOnEscape, true)
      if (hover === undefined && target === undefined) return removeEscape

      let frame = 0
      const measure = () => {
        const origin = layer.getBoundingClientRect()
        const next: Measured = {
          hover: relativeBox(origin, hover?.locate()),
          target: relativeBox(origin, target?.locate()),
          width: Math.round(origin.width),
          height: Math.round(origin.height),
        }
        setMeasured((previous) =>
          sameBox(previous.hover, next.hover) &&
          sameBox(previous.target, next.target) &&
          previous.width === next.width &&
          previous.height === next.height
            ? previous
            : next,
        )
        frame = requestAnimationFrame(measure)
      }
      measure()
      return () => {
        cancelAnimationFrame(frame)
        removeEscape()
      }
    },
    [hover, target],
  )

  const focusInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus({ preventScroll: true })
  }, [])

  const text =
    target !== undefined && draft.targetId === target.id ? draft.value : ""

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = text.trim()
    if (target === undefined || trimmed.length === 0) return
    onSubmit(target, trimmed)
    setDraft({ targetId: undefined, value: "" })
  }

  const hoverBox = target === undefined ? measured.hover : undefined
  const targetBox = target === undefined ? undefined : measured.target

  return (
    <div ref={attachLayer} {...stylex.props(s.commentLayer)}>
      {hover !== undefined && hoverBox !== undefined ? (
        <div
          aria-hidden="true"
          {...stylex.props(s.commentHover)}
          style={hoverBox}
        />
      ) : null}
      {target !== undefined ? (
        <>
          {targetBox !== undefined ? (
            <div
              aria-hidden="true"
              {...stylex.props(browser.pickedHighlight)}
              style={targetBox}
            />
          ) : null}
          <form
            onSubmit={submit}
            onPointerDown={(event) => event.stopPropagation()}
            {...stylex.props(p0.glass, browser.commentPopover, s.commentForm)}
            style={popoverPosition(
              targetBox ?? {
                left: measured.width / 2,
                top: measured.height / 2,
                width: 0,
                height: 0,
              },
              measured.width,
              measured.height,
            )}
            aria-label={`Comment on ${target.label}`}
          >
            <input
              ref={focusInput}
              type="text"
              aria-label="Document comment"
              placeholder="Add a comment…"
              value={text}
              onChange={(event) =>
                setDraft({
                  targetId: target.id,
                  value: event.currentTarget.value,
                })
              }
              {...stylex.props(browser.commentInput)}
            />
            <button
              type="submit"
              aria-label="Add comment"
              disabled={text.trim().length === 0}
              {...stylex.props(browser.commentSubmit)}
            >
              <Icon name="send" size={16} tone="inherit" />
            </button>
          </form>
        </>
      ) : null}
    </div>
  )
}
