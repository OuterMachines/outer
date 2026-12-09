import { styles as s0 } from "#components/sidebar-resize-handle/sidebar-resize-handle.stylex"
import { usePointerDragBinding } from "#hooks/use-pointer-drag-binding/use-pointer-drag-binding"
import { Tooltip as AstryxTooltip } from "@astryxdesign/core/Tooltip"
import * as stylex from "@stylexjs/stylex"
import { useRef, useState, type KeyboardEvent } from "react"

type ResizeOrigin = {
  readonly clientX: number
  readonly value: number
  currentValue: number
}

export type SidebarResizeHandleProps = {
  readonly value: number
  readonly minimum: number
  readonly maximum: number
  readonly onValueChange: (value: number) => void
  readonly onValueCommit?: (value: number) => void
  readonly edge?: "leading" | "trailing"
  readonly label?: string
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.round(Math.min(maximum, Math.max(minimum, value)))

export function SidebarResizeHandle({
  value,
  minimum,
  maximum,
  onValueChange,
  onValueCommit,
  edge = "leading",
  label = "Resize sidebar",
}: SidebarResizeHandleProps) {
  const direction = edge === "trailing" ? -1 : 1
  const origin = useRef<ResizeOrigin | undefined>(undefined)
  const [dragging, setDragging] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const pointerDrag = usePointerDragBinding<HTMLDivElement>({
    onStart: ({ clientX }) => {
      origin.current = {
        clientX,
        value,
        currentValue: value,
      }
      setDragging(true)
    },
    onMove: ({ clientX }) => {
      const activeOrigin = origin.current
      if (activeOrigin === undefined) return
      const nextValue = clamp(
        activeOrigin.value + direction * (clientX - activeOrigin.clientX),
        minimum,
        maximum,
      )
      activeOrigin.currentValue = nextValue
      onValueChange(nextValue)
    },
    onEnd: () => {
      const activeOrigin = origin.current
      setDragging(false)
      if (activeOrigin === undefined) return
      origin.current = undefined
      onValueCommit?.(activeOrigin.currentValue)
    },
  })

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const nextValue =
      event.key === "ArrowLeft"
        ? value - direction * 8
        : event.key === "ArrowRight"
          ? value + direction * 8
          : event.key === "Home"
            ? minimum
            : event.key === "End"
              ? maximum
              : undefined
    if (nextValue === undefined) return
    event.preventDefault()
    const clamped = clamp(nextValue, minimum, maximum)
    onValueChange(clamped)
    onValueCommit?.(clamped)
  }

  return (
    <AstryxTooltip
      content="Resize"
      placement={edge === "trailing" ? "start" : "end"}
      isEnabled={!dragging}
      hasHoverIndication={false}
    >
      <div
        {...pointerDrag}
        {...stylex.props(s0.handle)}
        role="separator"
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={value}
        tabIndex={0}
        data-outer-sidebar-resize-handle="true"
        onKeyDown={resizeWithKeyboard}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={(event) =>
          setFocused(event.currentTarget.matches(":focus-visible"))
        }
        onBlur={() => setFocused(false)}
      >
        <span
          {...stylex.props(
            s0.grip,
            (hovered || dragging || focused) && s0.gripShown,
          )}
        />
      </div>
    </AstryxTooltip>
  )
}
