import { styles as s0 } from "#components/segmented-control/segmented-control.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import type { UiIconName } from "#icons/types"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { useRef } from "react"

export interface SegmentedControlSegment {
  readonly id: string
  readonly label: string
  readonly icon?: UiIconName
}

export function SegmentedControl({
  label,
  segments,
  selected,
  onSelect,
  presentation = "default",
  disabled = false,
  panelId,
}: {
  readonly label: string
  readonly segments: ReadonlyArray<SegmentedControlSegment>
  readonly selected: string
  readonly onSelect: (id: string) => void
  readonly presentation?: "default" | "icons" | "glass"
  readonly disabled?: boolean
  readonly panelId?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const selectedIndex = segments.findIndex((segment) => segment.id === selected)
  return (
    <div
      ref={list}
      {...stylex.props(
        s0.control,
        presentation !== "default" && p0.glassTrack,
        presentation === "icons" && s0.iconControl(segments.length),
        presentation === "glass" && s0.glassControl,
      )}
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => {
        if (
          disabled ||
          !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
        )
          return
        event.preventDefault()
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? segments.length - 1
              : (selectedIndex +
                  (event.key === "ArrowRight" ? 1 : -1) +
                  segments.length) %
                segments.length
        const segment = segments[next]
        if (segment) {
          onSelect(segment.id)
          const buttons =
            list.current?.querySelectorAll<HTMLButtonElement>("button")
          buttons?.[next]?.focus()
        }
      }}
    >
      {presentation !== "default" ? (
        <span
          {...stylex.props(
            s0.indicator(segments.length, Math.max(0, selectedIndex)),
            p0.glassThumb,
            selectedIndex < 0 && s0.indicatorHidden,
          )}
          aria-hidden="true"
        />
      ) : null}
      {segments.map((segment, index) => {
        const isSelected = segment.id === selected
        const previous = segments[index - 1]
        const dividerHidden =
          index === 0 || isSelected || previous?.id === selected
        return (
          <SegmentWithDivider
            key={segment.id}
            segment={segment}
            selected={isSelected}
            showDivider={presentation === "default" && index > 0}
            dividerHidden={dividerHidden}
            onSelect={onSelect}
            presentation={presentation}
            disabled={disabled}
            panelId={panelId}
          />
        )
      })}
    </div>
  )
}

const SegmentWithDivider = ({
  segment,
  selected,
  showDivider,
  dividerHidden,
  onSelect,
  presentation,
  disabled,
  panelId,
}: {
  readonly segment: SegmentedControlSegment
  readonly selected: boolean
  readonly showDivider: boolean
  readonly dividerHidden: boolean
  readonly onSelect: (id: string) => void
  readonly presentation: "default" | "icons" | "glass"
  readonly disabled: boolean
  readonly panelId?: string
}) => (
  <>
    {showDivider ? (
      <span
        {...stylex.props(s0.divider, dividerHidden && s0.dividerHidden)}
        aria-hidden="true"
      />
    ) : null}
    <Tooltip
      content={segment.label}
      placement="above"
      isEnabled={presentation === "icons"}
    >
      <button
        {...stylex.props(
          s0.segment,
          presentation === "icons" && s0.iconSegment,
          presentation === "glass" && s0.glassSegment,
          selected &&
            (presentation !== "default" ? s0.iconSelected : s0.selected),
        )}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-label={segment.label}
        id={panelId === undefined ? undefined : `${panelId}-tab-${segment.id}`}
        aria-controls={panelId}
        tabIndex={selected ? 0 : -1}
        disabled={disabled}
        onClick={() => onSelect(segment.id)}
      >
        {presentation === "icons" && segment.icon !== undefined ? (
          <Icon name={segment.icon} size={20} tone="inherit" />
        ) : (
          segment.label
        )}
      </button>
    </Tooltip>
  </>
)
