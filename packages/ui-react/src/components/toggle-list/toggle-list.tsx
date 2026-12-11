import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import {
  type ReactNode,
  useId,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react"
import { Avatar } from "#components/avatar/avatar"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { ProgressBar } from "#components/progress-bar/progress-bar"
import { reordered } from "#components/row-order/row-order"
import { styles as frame } from "#components/plugin-folders-dialog/plugin-folders-dialog.stylex"
import { SearchField } from "#components/search-field/search-field"
import { Text } from "#components/text/text"
import { styles as toggle } from "#components/settings-row/settings-row.stylex"
import { styles as s } from "#components/toggle-list/toggle-list.stylex"
import { RunningIcon } from "#icons/running/running"
import { type UiIconName } from "#icons/types"

export type ToggleListItemStatus = {
  readonly label: string
  readonly tone: "subtle" | "accent" | "attention" | "critical"
  readonly progress?: number
  readonly busy?: boolean
}

export type ToggleListItemAction = {
  readonly label: string
  readonly onPress: () => void
}

export type ToggleListItem = {
  readonly id: string
  readonly title: string
  readonly detail?: string
  readonly icon: UiIconName
  readonly image?: string
  readonly avatar?: { readonly src?: string }
  readonly enabled: boolean
  readonly locked?: string
  readonly unavailable?: string
  readonly status?: ToggleListItemStatus
  readonly action?: ToggleListItemAction
}

type ToggleListNoun = { readonly one: string; readonly many: string }

type ToggleListOpen = {
  readonly label: string
  readonly onOpen: (id: string) => void
}

export type ToggleListChange = (
  ids: ReadonlyArray<string>,
  enabled: boolean,
) => void

export type ToggleListSection = {
  readonly id: string
  readonly label: string
  readonly noun: ToggleListNoun
  readonly emptyIcon: UiIconName
  readonly items: ReadonlyArray<ToggleListItem>
  readonly open?: ToggleListOpen
  readonly onToggle: ToggleListChange
}

export type ToggleListDetail = {
  readonly title: string
  readonly description: string
  readonly sections: ReadonlyArray<ToggleListSection>
}

type ToggleDrag = {
  readonly ids: ReadonlyArray<string>
  readonly from: boolean
  readonly over?: boolean
  readonly before?: string
}

type ToggleSelection = {
  readonly ids: ReadonlySet<string>
  readonly anchor?: string
}

const ROW = "data-toggle-row"

const noneBusy: ReadonlySet<string> = new Set()

const unlocked = (items: ReadonlyArray<ToggleListItem>) =>
  items.filter(
    (item) => item.locked === undefined && item.unavailable === undefined,
  )

const switchable = (items: ReadonlyArray<ToggleListItem>, enabled: boolean) =>
  unlocked(items)
    .filter((item) => item.enabled !== enabled)
    .map((item) => item.id)

const matches = (item: ToggleListItem, needle: string) =>
  needle === "" ||
  item.title.toLowerCase().includes(needle) ||
  (item.detail?.toLowerCase().includes(needle) ?? false)

function ItemMark({ item }: { readonly item: ToggleListItem }) {
  return item.avatar === undefined ? (
    <PluginMark
      icon={item.icon}
      size={28}
      {...(item.image === undefined ? {} : { image: item.image })}
    />
  ) : (
    <Avatar name={item.title} src={item.avatar.src} size="mark" decorative />
  )
}

export function ToggleSwitch({
  label,
  checked,
  locked,
  disabled,
  focusable = false,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly locked?: string
  readonly disabled: boolean
  readonly focusable?: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <button
      {...stylex.props(
        toggle.switch,
        toggle.pageSwitch,
        checked && toggle.pageSwitchOn,
      )}
      type="button"
      role="switch"
      tabIndex={focusable ? 0 : -1}
      aria-checked={checked}
      aria-label={label}
      title={locked}
      disabled={disabled || locked !== undefined}
      onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span
        {...stylex.props(
          toggle.knob,
          toggle.pageKnob,
          checked && toggle.pageKnobOn,
        )}
        aria-hidden="true"
      />
    </button>
  )
}

function ToggleListItemActionButton({
  action,
  title,
  disabled,
}: {
  readonly action: ToggleListItemAction
  readonly title: string
  readonly disabled: boolean
}) {
  return (
    <button
      type="button"
      aria-label={`${action.label}: ${title}`}
      disabled={disabled}
      {...stylex.props(s.itemAction)}
      onClick={(event) => {
        event.stopPropagation()
        action.onPress()
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {action.label}
    </button>
  )
}

function ItemStatus({
  title,
  status,
}: {
  readonly title: string
  readonly status: ToggleListItemStatus
}) {
  return (
    <span {...stylex.props(s.status)} role="status">
      {status.busy === true ? <RunningIcon size={14} tone="subtle" /> : null}
      <Text size="micro" tone={status.tone}>
        {status.label}
      </Text>
      {status.progress === undefined ? null : (
        <ProgressBar
          value={status.progress}
          label={`${title}: ${status.label}`}
          width={56}
        />
      )}
    </span>
  )
}

export function ToggleListCard({
  item,
  pending,
  busy = false,
  onToggle,
  children,
}: {
  readonly item: ToggleListItem
  readonly pending: boolean
  readonly busy?: boolean
  readonly onToggle?: (enabled: boolean) => void
  readonly children?: ReactNode
}) {
  const locked = item.locked ?? item.unavailable
  return (
    <div {...stylex.props(s.sectionList)}>
      <div {...stylex.props(s.row, s.cardRow, !item.enabled && s.disabledRow)}>
        <span {...stylex.props(s.mark, s.cardMark)}>
          <ItemMark item={item} />
        </span>
        <span {...stylex.props(s.copy)}>
          <Text size="caption" truncate>
            {item.title}
          </Text>
          {item.detail === undefined ? null : (
            <Text size="micro" tone="subtle" truncate>
              {item.detail}
            </Text>
          )}
        </span>
        <span {...stylex.props(s.trail)}>
          {item.status === undefined ? null : (
            <ItemStatus title={item.title} status={item.status} />
          )}
          {item.action === undefined ? null : (
            <ToggleListItemActionButton
              action={item.action}
              title={item.title}
              disabled={pending}
            />
          )}
          {locked === undefined ? null : (
            <Icon name="lock" size={12} tone="subtle" />
          )}
          {busy ? (
            <RunningIcon
              size={14}
              tone="muted"
              label={`Saving ${item.title}`}
            />
          ) : null}
          {onToggle === undefined ? null : (
            <ToggleSwitch
              label={`${item.enabled ? "Disable" : "Enable"} ${item.title}`}
              checked={item.enabled}
              disabled={pending || busy}
              focusable
              {...(locked === undefined ? {} : { locked })}
              onChange={onToggle}
            />
          )}
        </span>
      </div>
      {children === undefined || children === null ? null : (
        <div {...stylex.props(s.cardBody)}>{children}</div>
      )}
    </div>
  )
}

const rowsOf = (element: Element | null) =>
  element === null ? [] : [...element.querySelectorAll<HTMLElement>(`[${ROW}]`)]

const dropBefore = (event: ReactDragEvent<HTMLElement>) =>
  rowsOf(event.currentTarget).find((row) => {
    const box = row.getBoundingClientRect()
    return event.clientY < box.top + box.height / 2
  })?.dataset.toggleRow ?? ""

export function ToggleList({
  label,
  noun,
  emptyIcon,
  items: given,
  pending,
  busy = noneBusy,
  reordering = false,
  compact = false,
  open,
  onToggle,
  onReorder,
}: {
  readonly label: string
  readonly noun: ToggleListNoun
  readonly emptyIcon: UiIconName
  readonly items: ReadonlyArray<ToggleListItem>
  readonly pending: boolean
  readonly busy?: ReadonlySet<string>
  readonly reordering?: boolean
  readonly compact?: boolean
  readonly open?: ToggleListOpen
  readonly onToggle: ToggleListChange
  readonly onReorder?: (enabledIds: ReadonlyArray<string>) => void
}) {
  const [requested, setRequested] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  )
  const saving = pending || busy.size > 0
  const [settling, setSettling] = useState(saving)
  if (settling !== saving) {
    setSettling(saving)
    if (!saving) setRequested(new Map())
  }
  const items = given.map((item) => {
    const wanted = requested.get(item.id)
    return wanted === undefined || wanted === item.enabled
      ? item
      : { ...item, enabled: wanted }
  })
  const waiting = (item: ToggleListItem) =>
    busy.has(item.id) ||
    given.some(
      (original) =>
        original.id === item.id && original.enabled !== item.enabled,
    )
  const [query, setQuery] = useState("")
  const [selection, setSelection] = useState<ToggleSelection>({
    ids: new Set(),
  })
  const [drag, setDrag] = useState<ToggleDrag>()
  const [hovered, setHovered] = useState<string>()
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const needle = query.trim().toLowerCase()
  const shown = items.filter((item) => matches(item, needle))
  const enabled = shown.filter((item) => item.enabled)
  const disabled = shown.filter((item) => !item.enabled)
  const order = [...enabled, ...disabled]
  const selected = order.filter((item) => selection.ids.has(item.id))
  const focusId =
    order.find((item) => item.id === selection.anchor)?.id ?? order[0]?.id
  const reorderable = onReorder !== undefined && !pending && !reordering
  const change = (ids: ReadonlyArray<string>, on: boolean) => {
    if (ids.length === 0) return
    setRequested(new Map([...requested, ...ids.map((id) => [id, on] as const)]))
    onToggle(ids, on)
  }
  const focusRow = (id: string) =>
    rowsOf(box)
      .find((row) => row.dataset.toggleRow === id)
      ?.focus()
  const select = (ids: ReadonlyArray<string>, anchor: string | undefined) =>
    setSelection(
      anchor === undefined
        ? { ids: new Set(ids) }
        : { ids: new Set(ids), anchor },
    )
  const press = (item: ToggleListItem, event: ReactMouseEvent) => {
    const from = order.findIndex((other) => other.id === selection.anchor)
    const to = order.findIndex((other) => other.id === item.id)
    if (event.shiftKey && from >= 0 && to >= 0) {
      const [low, high] = from < to ? [from, to] : [to, from]
      select(
        order.slice(low, high + 1).map((other) => other.id),
        selection.anchor,
      )
      return
    }
    if (event.metaKey || event.ctrlKey) {
      select(
        selection.ids.has(item.id)
          ? [...selection.ids].filter((id) => id !== item.id)
          : [...selection.ids, item.id],
        item.id,
      )
      return
    }
    select([item.id], item.id)
  }
  const pick = (item: ToggleListItem, event: ReactMouseEvent) => {
    if (event.shiftKey) {
      press(item, event)
      return
    }
    select(
      selection.ids.has(item.id)
        ? [...selection.ids].filter((id) => id !== item.id)
        : [...selection.ids, item.id],
      item.id,
    )
  }
  const moveBy = (item: ToggleListItem, step: number) => {
    if (!reorderable || !item.enabled) return
    const all = items.filter((other) => other.enabled).map((other) => other.id)
    const index = all.indexOf(item.id)
    const target = index + step
    if (index < 0 || target < 0 || target >= all.length) return
    const next = all.filter((id) => id !== item.id)
    next.splice(target, 0, item.id)
    onReorder?.(next)
  }
  const keyDown = (item: ToggleListItem, event: ReactKeyboardEvent) => {
    const index = order.findIndex((other) => other.id === item.id)
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      if (event.altKey) {
        moveBy(item, step)
        return
      }
      const next = order[index + step]
      if (next === undefined) return
      if (event.shiftKey)
        select([...selection.ids, next.id], selection.anchor ?? item.id)
      else select([next.id], next.id)
      focusRow(next.id)
      return
    }
    if (event.key === " ") {
      event.preventDefault()
      const targets = selection.ids.has(item.id) ? selected : [item]
      change(switchable(targets, !item.enabled), !item.enabled)
      return
    }
    if (event.key === "Enter" && open !== undefined) {
      event.preventDefault()
      open.onOpen(item.id)
      return
    }
    if (event.key === "a" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      select(
        order.map((other) => other.id),
        item.id,
      )
      return
    }
    if (event.key === "Escape" && selection.ids.size > 0) {
      event.preventDefault()
      event.stopPropagation()
      select([], item.id)
    }
  }
  const dragOver = (side: boolean, event: ReactDragEvent<HTMLElement>) => {
    if (drag === undefined) return
    const sorting = side && drag.from && reorderable
    if (side === drag.from && !sorting) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    const before = sorting ? dropBefore(event) : undefined
    if (drag.over !== side || drag.before !== before)
      setDrag(
        before === undefined
          ? { ids: drag.ids, from: drag.from, over: side }
          : { ids: drag.ids, from: drag.from, over: side, before },
      )
  }
  const dragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (
      drag === undefined ||
      (event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget))
    )
      return
    setDrag({ ids: drag.ids, from: drag.from })
  }
  const drop = (side: boolean, event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault()
    setDrag(undefined)
    if (drag === undefined) return
    if (side !== drag.from) {
      change(
        switchable(
          items.filter((item) => drag.ids.includes(item.id)),
          side,
        ),
        side,
      )
      return
    }
    if (!side || drag.before === undefined) return
    const all = items.filter((item) => item.enabled).map((item) => item.id)
    const next = reordered(all, drag.ids, drag.before)
    if (next.some((id, index) => id !== all[index])) onReorder?.(next)
  }
  const row = (item: ToggleListItem, index: number, list: typeof shown) => {
    const isSelected = selection.ids.has(item.id)
    const sorting =
      drag?.over === true && drag.from && item.enabled && reorderable
    const movable =
      !pending &&
      !reordering &&
      item.unavailable === undefined &&
      (item.locked === undefined || (reorderable && item.enabled))
    const itemBusy = waiting(item)
    return (
      <div
        key={item.id}
        {...{ [ROW]: item.id }}
        role="option"
        aria-selected={isSelected}
        aria-busy={itemBusy || undefined}
        tabIndex={item.id === focusId ? 0 : -1}
        draggable={movable}
        {...stylex.props(
          s.row,
          movable && s.draggable,
          isSelected && s.selected,
          !item.enabled && s.disabledRow,
          drag?.ids.includes(item.id) === true && s.muted,
          sorting && drag.before === item.id && s.dropBefore,
          sorting &&
            drag.before === "" &&
            index === list.length - 1 &&
            s.dropAfter,
        )}
        onClick={(event) => press(item, event)}
        onPointerEnter={() => setHovered(item.id)}
        onPointerLeave={() =>
          setHovered((current) => (current === item.id ? undefined : current))
        }
        onDoubleClick={() => open?.onOpen(item.id)}
        onKeyDown={(event) => keyDown(item, event)}
        onDragStart={(event) => {
          const ids = isSelected
            ? selected
                .filter(
                  (other) =>
                    other.enabled === item.enabled &&
                    other.unavailable === undefined &&
                    (other.locked === undefined ||
                      (reorderable && other.enabled)),
                )
                .map((other) => other.id)
            : [item.id]
          event.dataTransfer.effectAllowed = "move"
          event.dataTransfer.setData("text/plain", ids.join("\n"))
          setDrag({ ids, from: item.enabled })
        }}
        onDragEnd={() => setDrag(undefined)}
      >
        <button
          type="button"
          role="checkbox"
          tabIndex={-1}
          aria-checked={isSelected}
          aria-label={`Select ${item.title}`}
          {...stylex.props(s.mark)}
          onClick={(event) => {
            event.stopPropagation()
            pick(item, event)
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {isSelected || hovered === item.id || selected.length > 0 ? (
            <span {...stylex.props(s.check, isSelected && s.checked)}>
              {isSelected ? (
                <Icon name="check" size={12} tone="inherit" />
              ) : null}
            </span>
          ) : (
            <ItemMark item={item} />
          )}
        </button>
        <span {...stylex.props(s.copy)}>
          <Text size="caption" truncate>
            {item.title}
          </Text>
          {item.detail === undefined ? null : (
            <Text size="micro" tone="subtle" truncate>
              {item.detail}
            </Text>
          )}
        </span>
        <span {...stylex.props(s.trail)}>
          {item.status === undefined ? null : (
            <ItemStatus title={item.title} status={item.status} />
          )}
          {item.action === undefined ? null : (
            <ToggleListItemActionButton
              action={item.action}
              title={item.title}
              disabled={pending}
            />
          )}
          {item.locked === undefined ? null : (
            <Icon name="lock" size={12} tone="subtle" />
          )}
          {itemBusy ? <RunningIcon size={14} tone="subtle" /> : null}
          <ToggleSwitch
            label={`${item.enabled ? "Disable" : "Enable"} ${item.title}`}
            checked={item.enabled}
            disabled={pending || busy.has(item.id)}
            {...(item.locked === undefined
              ? item.unavailable === undefined
                ? {}
                : { locked: item.unavailable }
              : { locked: item.locked })}
            onChange={(on) => change([item.id], on)}
          />
          {open === undefined ? null : (
            <IconButton
              icon="chevron"
              label={`${open.label}: ${item.title}`}
              size="compact"
              disabled={pending}
              onPress={() => open.onOpen(item.id)}
            />
          )}
        </span>
      </div>
    )
  }
  const section = (side: boolean, list: typeof shown) => {
    const name = side ? "Enabled" : "Disabled"
    const accepting =
      drag !== undefined &&
      drag.over === side &&
      drag.from !== side &&
      drag.ids.length > 0
    const dropHint = `Drop ${noun.many} here to ${side ? "enable" : "disable"} them`
    return (
      <section
        key={name}
        aria-label={`${name} ${noun.many}`}
        {...stylex.props(s.section)}
        onDragOver={(event) => dragOver(side, event)}
        onDragLeave={dragLeave}
        onDrop={(event) => drop(side, event)}
      >
        <header {...stylex.props(s.sectionHeader, !side && s.laterHeader)}>
          <Text size="micro" tone="subtle">
            {name}
          </Text>
          <Text size="micro" tone="subtle">
            {String(list.length)}
          </Text>
        </header>
        <div
          role="listbox"
          aria-label={`${name} ${noun.many}`}
          aria-multiselectable="true"
          {...stylex.props(s.sectionList, accepting && s.dropTarget)}
        >
          {list.length === 0 ? (
            <div {...stylex.props(s.placeholder, accepting && s.dropHintOver)}>
              {needle !== ""
                ? `No ${side ? "enabled" : "disabled"} ${noun.many} match`
                : side
                  ? `No ${noun.many} enabled. ${dropHint}`
                  : `Every ${noun.one} is enabled. ${dropHint}`}
            </div>
          ) : (
            [
              ...list.map((item, index) => row(item, index, list)),
              <div
                key="drop-hint"
                aria-hidden="true"
                {...stylex.props(s.dropHint, accepting && s.dropHintOver)}
              >
                {dropHint}
              </div>,
            ]
          )}
        </div>
      </section>
    )
  }
  const selectedOn = switchable(selected, true)
  const selectedOff = switchable(selected, false)
  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.toolbar)}>
        <div {...stylex.props(s.search)}>
          <SearchField
            label={`Filter ${noun.many}`}
            value={query}
            presentation="glass"
            onValueChange={setQuery}
          />
        </div>
        {selected.length > 0 ? (
          <div {...stylex.props(s.actions)}>
            <span {...stylex.props(s.selectionCount)} aria-live="polite">
              {`${selected.length} selected`}
            </span>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending || selectedOn.length === 0}
              onPress={() => change(selectedOn, true)}
            >
              Enable
            </Button>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending || selectedOff.length === 0}
              onPress={() => change(selectedOff, false)}
            >
              Disable
            </Button>
            <IconButton
              icon="close"
              label="Clear selection"
              size="compact"
              onPress={() => select([], selection.anchor)}
            />
          </div>
        ) : (
          <div {...stylex.props(s.actions)}>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending || switchable(shown, true).length === 0}
              onPress={() => change(switchable(shown, true), true)}
            >
              Enable all
            </Button>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending || switchable(shown, false).length === 0}
              onPress={() => change(switchable(shown, false), false)}
            >
              Disable all
            </Button>
          </div>
        )}
      </div>
      <div
        ref={setBox}
        role="group"
        aria-label={label}
        {...stylex.props(s.box)}
      >
        <div {...stylex.props(s.scroller, compact && s.compactScroller)}>
          {items.length === 0 ? (
            <div {...stylex.props(s.empty, compact && s.compactEmpty)}>
              <Icon name={emptyIcon} size={24} tone="subtle" />
              <span>{`No ${noun.many} to choose from`}</span>
            </div>
          ) : shown.length === 0 ? (
            <div {...stylex.props(s.empty, compact && s.compactEmpty)}>
              <Icon name="search" size={22} tone="subtle" />
              <span>{`No ${noun.many} match “${query.trim()}”`}</span>
            </div>
          ) : (
            [section(true, enabled), section(false, disabled)]
          )}
        </div>
      </div>
      {compact || items.length === 0 ? null : (
        <p {...stylex.props(s.hint)}>
          {`Drag rows between Enabled and Disabled${onReorder === undefined ? "" : ", or within Enabled to reorder"}. Click icons to select several.`}
        </p>
      )}
    </div>
  )
}

export function ToggleListDialog({
  open,
  title,
  description,
  notice,
  noun,
  emptyIcon,
  items,
  pending,
  busy,
  reordering,
  error,
  hint,
  create,
  refresh,
  detail,
  itemAction,
  onToggle,
  onReorder,
  onClose,
}: {
  readonly open: boolean
  readonly title: string
  readonly description: string
  readonly notice?: ReactNode
  readonly noun: ToggleListNoun
  readonly emptyIcon: UiIconName
  readonly items: ReadonlyArray<ToggleListItem>
  readonly pending: boolean
  readonly busy?: ReadonlySet<string>
  readonly reordering?: boolean
  readonly error?: string
  readonly hint?: string
  readonly create?: { readonly label: string; readonly onPress: () => void }
  readonly refresh?: {
    readonly label: string
    readonly refreshing: boolean
    readonly onPress: () => void
  }
  readonly detail?: {
    readonly label: string
    readonly of: (id: string) => ToggleListDetail | undefined
  }
  readonly itemAction?: ToggleListOpen
  readonly onToggle: ToggleListChange
  readonly onReorder?: (enabledIds: ReadonlyArray<string>) => void
  readonly onClose: () => void
}) {
  const id = useId()
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  const [opened, setOpened] = useState<string>()
  const view =
    opened === undefined || !items.some((item) => item.id === opened)
      ? undefined
      : detail?.of(opened)
  const close = () => {
    setOpened(undefined)
    onClose()
  }
  const opener =
    detail === undefined
      ? itemAction
      : { label: detail.label, onOpen: setOpened }
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(value: boolean) => {
        if (!value && !pending) close()
      }}
      purpose={pending ? "required" : "info"}
      padding={0}
      width={520}
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, frame.dialog]}
    >
      <div {...stylex.props(frame.content, frame.pinnedContent)}>
        <header {...stylex.props(frame.header, frame.pinned)}>
          <div {...stylex.props(frame.headingRow)}>
            {view === undefined ? null : (
              <IconButton
                icon="back"
                label={`Back to ${title.toLowerCase()}`}
                native
                size="compact"
                disabled={pending}
                onPress={() => setOpened(undefined)}
              />
            )}
            <div {...stylex.props(frame.heading)}>
              <h2 id={id} {...stylex.props(frame.title)}>
                {view?.title ?? title}
              </h2>
              <p id={`${id}-description`} {...stylex.props(frame.description)}>
                {view?.description ?? description}
              </p>
              {view === undefined ? notice : null}
            </div>
          </div>
          <div {...stylex.props(s.actions)}>
            {refresh === undefined || view !== undefined ? null : (
              <IconButton
                icon="refresh"
                label={refresh.label}
                native
                size="compact"
                disabled={pending || refresh.refreshing}
                onPress={refresh.onPress}
              />
            )}
            <IconButton
              icon="close"
              label={`Close ${title.toLowerCase()}`}
              native
              size="compact"
              disabled={pending}
              onPress={close}
            />
          </div>
        </header>
        <div
          ref={bodyRef}
          {...stylex.props(frame.body, scrollEdgeFade(bodyEdges))}
        >
          {view === undefined ? (
            <ToggleList
              label={title}
              noun={noun}
              emptyIcon={emptyIcon}
              items={items}
              pending={pending}
              busy={busy ?? noneBusy}
              reordering={reordering ?? false}
              {...(opener === undefined ? {} : { open: opener })}
              onToggle={onToggle}
              {...(onReorder === undefined ? {} : { onReorder })}
            />
          ) : (
            view.sections.map((section) => (
              <section key={section.id} {...stylex.props(frame.section)}>
                <h3 {...stylex.props(frame.sectionLabel)}>{section.label}</h3>
                <ToggleList
                  key={`${opened}:${section.id}`}
                  label={`${view.title} ${section.label.toLowerCase()}`}
                  noun={section.noun}
                  emptyIcon={section.emptyIcon}
                  items={section.items}
                  pending={pending}
                  compact
                  {...(section.open === undefined
                    ? {}
                    : { open: section.open })}
                  onToggle={section.onToggle}
                />
              </section>
            ))
          )}
          {error === undefined ? null : (
            <p role="alert" {...stylex.props(frame.description)}>
              {error}
            </p>
          )}
        </div>
        <footer {...stylex.props(frame.footer, frame.pinned)}>
          {create === undefined ? (
            <p {...stylex.props(frame.hint)}>{hint}</p>
          ) : (
            <Button
              variant="ghost"
              size="settings"
              disabled={pending}
              onPress={create.onPress}
            >
              {create.label}
            </Button>
          )}
          <Button
            size="settings"
            variant="native"
            disabled={pending}
            loading={pending}
            onPress={close}
          >
            Done
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}
