import { styles as primitives } from "#internal/presentation/primitives.stylex"
import { useScrollEdges } from "#hooks/use-scroll-edges/use-scroll-edges"
import * as stylex from "@stylexjs/stylex"
import { styles } from "#components/app-sidebar/app-sidebar.stylex"
import { styles as railStyles } from "#components/navigation-rail/navigation-rail.stylex"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { Icon } from "#components/icon/icon"
import { Avatar } from "#components/avatar/avatar"
import { StatusIndicator } from "#components/status-indicator/status-indicator"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import { IconButton } from "#components/icon-button/icon-button"
import {
  ActivityDot,
  NavigationRow,
} from "#components/navigation-row/navigation-row"
import { SearchField } from "#components/search-field/search-field"
import { Text } from "#components/text/text"
import { Stack } from "#components/stack/stack"
import { useCallback, useRef, useState, type PointerEvent } from "react"
import { Sidebar } from "#components/sidebar/sidebar"
import { UiSignalSchema } from "#internal/presentation/types"
import { Schema } from "effect"

export const AppSidebarItemSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  avatar: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  timestamp: Schema.optional(Schema.String),
  shortcut: Schema.optional(Schema.String),
  signal: Schema.optional(
    Schema.Struct({
      kind: UiSignalSchema,
      label: Schema.String,
    }),
  ),
})

export type AppSidebarItem = typeof AppSidebarItemSchema.Type

type RowSlot = {
  readonly id: string
  readonly top: number
  readonly height: number
}

type RowDrag = {
  readonly itemId: string
  readonly pointerId: number
  readonly startY: number
  readonly offsetY: number
  readonly moved: boolean
  readonly slots: ReadonlyArray<RowSlot>
}

const DRAG_START_DISTANCE_PX = 4

const draggedOrder = (drag: RowDrag): ReadonlyArray<RowSlot> => {
  const dragged = drag.slots.find((slot) => slot.id === drag.itemId)
  if (dragged === undefined) return drag.slots
  const center = dragged.top + dragged.height / 2 + drag.offsetY
  const others = drag.slots.filter((slot) => slot.id !== drag.itemId)
  const target = others.filter(
    (slot) => slot.top + slot.height / 2 < center,
  ).length
  return [...others.slice(0, target), dragged, ...others.slice(target)]
}

const rowShifts = (drag: RowDrag): ReadonlyMap<string, number> => {
  const [first, second] = drag.slots
  if (first === undefined) return new Map()
  const gap = second === undefined ? 0 : second.top - first.top - first.height
  const shifts = new Map<string, number>()
  let top = first.top
  for (const slot of draggedOrder(drag)) {
    shifts.set(slot.id, slot.id === drag.itemId ? drag.offsetY : top - slot.top)
    top += slot.height + gap
  }
  return shifts
}

export type AppSidebarProps = {
  readonly items: ReadonlyArray<AppSidebarItem>
  readonly pinnedItemId?: string
  readonly selectedItemId: string | undefined
  readonly onSelectItem: (itemId: string) => void
  readonly onPreviewItem?: (itemId: string) => void
  readonly onReorderItems?: (itemIds: ReadonlyArray<string>) => void
  readonly onCreate?: () => void
  readonly onCollapse?: () => void
  readonly rail?: boolean
  readonly showShortcuts?: boolean
  readonly titlebarInset?: boolean
  readonly width?: number
  readonly focusSearch?: boolean
  readonly onSearchFocus?: () => void
}

export function AppSidebar({
  items,
  pinnedItemId,
  selectedItemId,
  onSelectItem,
  onPreviewItem,
  onReorderItems,
  onCreate,
  onCollapse,
  rail = false,
  showShortcuts,
  titlebarInset,
  width,
  focusSearch = false,
  onSearchFocus,
}: AppSidebarProps) {
  const [railRef, edges] = useScrollEdges<HTMLDivElement>()
  const [query, setQuery] = useState("")
  const focusSearchInput = useCallback(
    (input: HTMLInputElement | null) => {
      if (focusSearch) input?.focus()
    },
    [focusSearch],
  )
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchingItems = items.filter((item) =>
    item.label.toLocaleLowerCase().includes(normalizedQuery),
  )
  const pinnedItem = matchingItems.find((item) => item.id === pinnedItemId)
  const remainingItems = matchingItems.filter(
    (item) => item.id !== pinnedItemId,
  )
  const rowElements = useRef(new Map<string, HTMLElement>())
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<RowDrag>()
  const reorderable =
    onReorderItems !== undefined &&
    normalizedQuery === "" &&
    remainingItems.length > 1
  const shifts =
    drag?.moved === true ? rowShifts(drag) : new Map<string, number>()
  const startDrag = (itemId: string, event: PointerEvent<HTMLElement>) => {
    if (!reorderable || event.button !== 0) return
    setDrag({
      itemId,
      pointerId: event.pointerId,
      startY: event.clientY,
      offsetY: 0,
      moved: false,
      slots: remainingItems.flatMap((item) => {
        const rect = rowElements.current.get(item.id)?.getBoundingClientRect()
        return rect === undefined
          ? []
          : [{ id: item.id, top: rect.top, height: rect.height }]
      }),
    })
  }
  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    if (drag === undefined || drag.pointerId !== event.pointerId) return
    const offsetY = event.clientY - drag.startY
    const moved = drag.moved || Math.abs(offsetY) > DRAG_START_DISTANCE_PX
    if (moved && !drag.moved)
      event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ ...drag, offsetY, moved })
  }
  const endDrag = (event: PointerEvent<HTMLElement>) => {
    if (drag === undefined || drag.pointerId !== event.pointerId) return
    setDrag(undefined)
    if (!drag.moved || onReorderItems === undefined) return
    suppressClick.current = true
    const order = draggedOrder({
      ...drag,
      offsetY: event.clientY - drag.startY,
    }).map((slot) => slot.id)
    if (order.some((id, index) => id !== drag.slots[index]?.id))
      onReorderItems(order)
  }
  const spaceButton = (item: AppSidebarItem) => {
    const selected = item.id === selectedItemId
    const avatar = (
      <Avatar
        name={item.label}
        src={item.avatar}
        size="rail"
        selected={selected}
        color={item.color}
        initials
        decorative
      />
    )
    const select = () => onSelectItem(item.id)
    const preview = () => onPreviewItem?.(item.id)
    if (!rail)
      return (
        <NavigationRow
          size="large"
          label={item.label}
          leading={avatar}
          description={item.description}
          timestamp={item.timestamp}
          shortcut={item.shortcut}
          showShortcut={showShortcuts}
          selected={selected}
          signal={item.signal}
          onPress={select}
          onPreview={preview}
        />
      )
    return (
      <Tooltip
        placement="end"
        alignment="center"
        content={
          <span {...stylex.props(styles.tooltip)}>
            {item.label}
            {item.shortcut && <ShortcutHint keys={item.shortcut} />}
          </span>
        }
      >
        <button
          ref={selected ? revealSpace : undefined}
          {...stylex.props(stylex.defaultMarker(), styles.railButton)}
          type="button"
          aria-current={selected ? "page" : undefined}
          aria-label={item.label}
          aria-description={item.signal?.label}
          onClick={select}
          onPointerEnter={preview}
          onFocus={preview}
        >
          <span
            {...stylex.props(
              railStyles.marker,
              item.signal?.kind === "unread" && railStyles.unread,
              selected && railStyles.current,
            )}
          />
          <span {...stylex.props(styles.tile)}>{avatar}</span>
          {showShortcuts && item.shortcut ? (
            <span {...stylex.props(styles.railShortcut)}>
              <ShortcutHint keys={item.shortcut} />
            </span>
          ) : item.signal && item.signal.kind !== "unread" ? (
            <span {...stylex.props(styles.railSignal)}>
              {item.signal.kind === "running" ? (
                <ActivityDot label={item.signal.label} signal="running" />
              ) : (
                <StatusIndicator
                  signal={item.signal.kind}
                  label={item.signal.label}
                />
              )}
            </span>
          ) : null}
        </button>
      </Tooltip>
    )
  }
  const rows = remainingItems.map((item) => (
    <div
      key={item.id}
      ref={(element) => {
        if (element !== null) rowElements.current.set(item.id, element)
        return () => {
          rowElements.current.delete(item.id)
        }
      }}
      {...stylex.props(
        styles.row,
        drag?.moved === true && styles.rowShifting,
        drag?.moved === true && drag.itemId === item.id && styles.rowDragging,
        styles.rowOffset(shifts.get(item.id) ?? 0),
      )}
      data-outer-space-row={item.id}
      onPointerDown={(event) => startDrag(item.id, event)}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={() => setDrag(undefined)}
      onClickCapture={(event) => {
        if (!suppressClick.current) return
        suppressClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {spaceButton(item)}
    </div>
  ))
  if (rail) {
    return (
      <div
        ref={railRef}
        {...stylex.props(
          styles.spaces,
          (edges.above || edges.below) && styles.scrollable,
          edges.above && styles.fadeAbove,
          edges.below && styles.fadeBelow,
        )}
        role="group"
        aria-label="Spaces"
      >
        {pinnedItem && spaceButton(pinnedItem)}
        {rows}
        {onCreate && (
          <Tooltip placement="end" content="Create Space">
            <button
              {...stylex.props(
                stylex.defaultMarker(),
                primitives.glassChip,
                railStyles.button,
              )}
              type="button"
              aria-label="Create Space"
              onClick={onCreate}
            >
              <span {...stylex.props(railStyles.marker)} />
              <Icon name="plus" size={20} tone="inherit" />
            </button>
          </Tooltip>
        )}
      </div>
    )
  }
  return (
    <Sidebar
      label="Spaces"
      titlebarInset={titlebarInset}
      width={width}
      header={null}
      searchPosition="top"
      search={
        <Stack direction="row" align="center" gap="tight">
          {onCollapse && (
            <IconButton
              icon="sidebar"
              label="Collapse sidebar"
              onPress={onCollapse}
            />
          )}
          <Stack grow>
            <SearchField
              label="Search spaces"
              value={query}
              onValueChange={setQuery}
              inputRef={focusSearchInput}
              onFocus={onSearchFocus}
            />
          </Stack>
          <IconButton icon="plus" label="Create Space" onPress={onCreate} />
        </Stack>
      }
    >
      {pinnedItem && spaceButton(pinnedItem)}
      {rows}
      {matchingItems.length === 0 ? (
        <Text tone="muted">No spaces found</Text>
      ) : null}
    </Sidebar>
  )
}

const revealSpace = (button: HTMLButtonElement | null) =>
  button?.scrollIntoView({ block: "nearest" })
