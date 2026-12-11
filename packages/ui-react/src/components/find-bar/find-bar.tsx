import { styles as s0 } from "#components/find-bar/find-bar.stylex"
import { IconButton } from "#components/icon-button/icon-button"
import { Icon } from "#components/icon/icon"
import {
  FIND_BAR_MARK,
  findRegionOffer,
  holdFindBar,
  presentFind,
  type FindTarget,
} from "#internal/find-in-page"
import type { FoundCount } from "#internal/found-text"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useState } from "react"
import { createPortal } from "react-dom"

export { offerFindRegion, openFind } from "#internal/find-in-page"

const NOTHING_FOUND: FoundCount = { count: 0, position: 0 }
const FOUND_PAINT = (stylex.props(s0.found).className ?? "")
  .split(" ")
  .filter((name) => name !== "")

function FindBar({
  target,
  onClose,
}: {
  readonly target: FindTarget
  readonly onClose: () => void
}) {
  const [query, setQuery] = useState("")
  const [found, setFound] = useState(NOTHING_FOUND)
  const place = useCallback(
    (bar: HTMLDivElement | null) =>
      bar === null ? undefined : holdFindBar(bar, target, FOUND_PAINT, onClose),
    [target, onClose],
  )
  const focusInput = useCallback(
    (input: HTMLInputElement | null) => {
      if (input === null) return undefined
      const before = input.ownerDocument.activeElement
      input.focus({ preventScroll: true })
      return () => {
        target.engine.end()
        if (
          input.ownerDocument.activeElement === input &&
          before instanceof HTMLElement &&
          before.isConnected
        )
          before.focus({ preventScroll: true })
      }
    },
    [target],
  )
  const offer = findRegionOffer(target.region)
  const search = (value: string) => {
    setQuery(value)
    findRegionOffer(target.region)?.onMove()
    target.engine.search(value, setFound)
  }
  const step = (direction: "up" | "down") => {
    findRegionOffer(target.region)?.onMove()
    target.engine.step(direction)
  }
  const conversation = target.kind === "conversation"
  const none = found.count === 0
  return (
    <div
      {...stylex.props(p0.floatingCard, s0.bar)}
      {...{ [FIND_BAR_MARK]: "" }}
      ref={place}
      role="search"
      aria-label={target.label}
    >
      <Icon name="search" size={14} tone="muted" />
      <input
        {...stylex.props(s0.input)}
        ref={focusInput}
        type="search"
        aria-label={target.label}
        placeholder={target.label}
        value={query}
        onChange={(event) => search(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            step(event.shiftKey === conversation ? "down" : "up")
          }
        }}
      />
      <span {...stylex.props(s0.count)} aria-live="polite">
        {query.trim() === ""
          ? ""
          : none
            ? "No results"
            : `${found.position} of ${found.count}${offer?.more === true ? "+" : ""}`}
      </span>
      <IconButton
        icon="chevron-up"
        label={conversation ? "Earlier match" : "Previous match"}
        size="compact"
        disabled={none}
        onPress={() => step("up")}
      />
      <IconButton
        icon="chevron-down"
        label={conversation ? "Later match" : "Next match"}
        size="compact"
        disabled={none}
        onPress={() => step("down")}
      />
      <IconButton
        icon="close"
        label="Close find"
        size="compact"
        onPress={onClose}
      />
    </div>
  )
}

export function FindLayer() {
  const [shown, setShown] = useState<{
    readonly target: FindTarget
    readonly turn: number
  }>()
  const close = useCallback(() => setShown(undefined), [])
  const attach = useCallback(
    (marker: HTMLSpanElement | null) =>
      marker === null
        ? undefined
        : presentFind({
            present: (target) =>
              setShown((held) => ({ target, turn: (held?.turn ?? 0) + 1 })),
            dismiss: (region) =>
              setShown((held) =>
                held?.target.region === region ? undefined : held,
              ),
          }),
    [],
  )
  return (
    <>
      <span ref={attach} hidden />
      {shown === undefined
        ? null
        : createPortal(
            <FindBar key={shown.turn} target={shown.target} onClose={close} />,
            shown.target.host,
          )}
    </>
  )
}
