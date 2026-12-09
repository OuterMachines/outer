import { usePopover } from "@astryxdesign/core/Popover"
import * as stylex from "@stylexjs/stylex"
import {
  Fragment,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import type { StyleXStyles } from "@stylexjs/stylex"
import { styles as menu } from "#components/checkbox-menu/checkbox-menu.stylex"
import { Icon } from "#components/icon/icon"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { SettingsRow } from "#components/settings-row/settings-row"
import { styles as s } from "#components/settings-picker/settings-picker.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"

export type SettingsPickerGroup = {
  readonly id: string
  readonly name: string
  readonly monogram: string
  readonly image?: string
}

export type SettingsPickerOption = {
  readonly value: string
  readonly label: string
  readonly detail?: string
  readonly groupId?: string
  readonly disabled?: boolean
}

type PickerProps = {
  readonly label: string
  readonly groups?: ReadonlyArray<SettingsPickerGroup>
  readonly options: ReadonlyArray<SettingsPickerOption>
  readonly value: string | undefined
  readonly placeholder?: string
  readonly unavailableLabel?: string
  readonly disabled?: boolean
  readonly onChange: (value: string) => void
}

const ALL = "__all__"

type PickerRow = {
  readonly xstyle: StyleXStyles
  readonly content: (summary: ReactNode) => ReactNode
}

export function SettingsPicker({
  description,
  ...picker
}: PickerProps & { readonly description?: string }) {
  return (
    <SettingsRow
      title={picker.label}
      variant="page"
      {...(description === undefined ? {} : { description })}
      control={{
        kind: "custom",
        node: (
          <span {...stylex.props(s.control)}>
            <PickerButton {...picker} presentation="settings" />
          </span>
        ),
      }}
    />
  )
}

export function PickerButton({
  label,
  groups = [],
  options,
  value,
  placeholder = "Choose…",
  unavailableLabel = "Unavailable",
  disabled,
  presentation,
  row: triggerRow,
  onChange,
}: PickerProps & {
  readonly presentation: "settings" | "field" | "row"
  readonly row?: PickerRow
}) {
  const id = useId()
  const listId = `${id}-list`
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const pendingFocus = useRef(false)
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState(ALL)
  const [activeKey, setActiveKey] = useState<string>()
  const shownGroups = groups.filter((group) =>
    options.some((option) => option.groupId === group.id),
  )
  const railed = shownGroups.length > 0
  const native = presentation === "row" && !railed
  const searchable = railed || native || options.length > 7
  const popover = usePopover({
    role: "none",
    hasCloseButton: false,
    hasSurface: false,
    hasAutoFocus: false,
    onShow: () => {
      pendingFocus.current = true
      focusOnOpen(searchRef.current ?? listRef.current)
    },
    onHide: () => {
      setQuery("")
      setActiveKey(undefined)
      triggerRef.current?.focus()
    },
    xstyle: [
      menu.popover,
      railed ? s.popover : s.plainPopover,
      native && s.nativePopover,
    ],
  })
  const focusOnOpen = (element: HTMLElement | null) => {
    if (element === null || !pendingFocus.current) return
    pendingFocus.current = false
    requestAnimationFrame(() => element.focus({ preventScroll: true }))
  }
  const groupOf = (groupId: string | undefined) =>
    groups.find((group) => group.id === groupId)
  const selected = options.find((option) => option.value === value)
  const selectedGroup = groupOf(selected?.groupId)
  const needle = query.trim().toLocaleLowerCase()
  const groupRank = (option: SettingsPickerOption) =>
    option.groupId === undefined
      ? -1
      : groups.findIndex((group) => group.id === option.groupId)
  const shown = options
    .filter(
      (option) =>
        (scope === ALL || option.groupId === scope) &&
        (needle === "" ||
          option.label.toLocaleLowerCase().includes(needle) ||
          (groupOf(option.groupId)?.name ?? "")
            .toLocaleLowerCase()
            .includes(needle)),
    )
    .toSorted((left, right) => groupRank(left) - groupRank(right))
  const keys = shown
    .filter((option) => option.disabled !== true)
    .map((option) => option.value)
  const optionId = (key: string) => `${id}-${keys.indexOf(key)}`
  const choose = (key: string) => {
    onChange(key)
    popover.hide()
  }
  const summary =
    value === undefined ? placeholder : (selected?.label ?? unavailableLabel)
  const moveActive = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      if (activeKey !== undefined && keys.includes(activeKey)) choose(activeKey)
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    if (keys.length === 0) return
    event.preventDefault()
    const current = activeKey === undefined ? -1 : keys.indexOf(activeKey)
    const next =
      event.key === "ArrowDown"
        ? (current + 1) % keys.length
        : current <= 0
          ? keys.length - 1
          : current - 1
    const key = keys[next]
    if (key === undefined) return
    setActiveKey(key)
    document.getElementById(optionId(key))?.scrollIntoView({ block: "nearest" })
  }
  const row = (option: SettingsPickerOption) => {
    const isDisabled = option.disabled === true
    return (
      <div
        key={option.value}
        id={isDisabled ? undefined : optionId(option.value)}
        role="option"
        aria-selected={option.value === value}
        aria-disabled={isDisabled || undefined}
        onPointerMove={() => {
          if (!isDisabled && activeKey !== option.value)
            setActiveKey(option.value)
        }}
        onPointerLeave={() => setActiveKey(undefined)}
        onClick={() => {
          if (!isDisabled) choose(option.value)
        }}
        {...stylex.props(
          s.option,
          native && s.nativeOption,
          option.value === activeKey &&
            (native ? s.nativeActiveOption : s.activeOption),
          isDisabled && s.disabledOption,
        )}
      >
        {native ? (
          <span aria-hidden="true" {...stylex.props(s.nativeCheck)}>
            {option.value === value ? (
              <Icon name="check" size={12} tone="inherit" />
            ) : null}
          </span>
        ) : null}
        <span {...stylex.props(s.optionLabel)}>{option.label}</span>
        {option.detail === undefined ? null : (
          <span
            {...stylex.props(
              s.optionDetail,
              native && option.value === activeKey && s.nativeActiveDetail,
            )}
          >
            {option.detail}
          </span>
        )}
        {option.value === value && !native ? (
          <span aria-hidden="true" {...stylex.props(s.check)}>
            <Icon name="check" size={14} tone="inherit" />
          </span>
        ) : null}
      </div>
    )
  }
  const railButton = (input: {
    readonly key: string
    readonly name: string
    readonly mark: ReactNode
  }) => (
    <button
      key={input.key}
      type="button"
      aria-label={input.name}
      aria-pressed={scope === input.key}
      title={input.name}
      onClick={() => {
        setScope(input.key)
        setActiveKey(undefined)
        searchRef.current?.focus()
      }}
      {...stylex.props(s.railButton, scope === input.key && s.railSelected)}
    >
      {input.mark}
    </button>
  )
  const list = (
    <div
      ref={(element) => {
        listRef.current = element
        if (!searchable) focusOnOpen(element)
      }}
      id={listId}
      role="listbox"
      aria-label={label}
      tabIndex={searchable ? undefined : -1}
      onKeyDown={searchable ? undefined : moveActive}
      {...stylex.props(s.list, native && s.nativeList)}
    >
      {shown.length === 0 ? (
        <div role="presentation" {...stylex.props(s.empty)}>
          {needle === "" ? "Nothing to choose" : "No matches"}
        </div>
      ) : (
        shown.map((option, index) => {
          const group = groupOf(option.groupId)
          return group === undefined ||
            scope !== ALL ||
            shown[index - 1]?.groupId === option.groupId ? (
            row(option)
          ) : (
            <Fragment key={`group-${group.id}`}>
              <div role="presentation" {...stylex.props(s.groupHeading)}>
                <PluginMark
                  size={14}
                  image={group.image}
                  monogram={group.monogram}
                />
                {group.name}
              </div>
              {row(option)}
            </Fragment>
          )
        })
      )}
    </div>
  )
  const search = searchable ? (
    <label {...stylex.props(native ? s.nativeSearch : s.search)}>
      <Icon name="search" size={native ? 14 : 16} tone="inherit" />
      <input
        ref={(element) => {
          searchRef.current = element
          focusOnOpen(element)
        }}
        type="search"
        role="combobox"
        aria-label={`Search ${label.toLowerCase()}`}
        aria-expanded={popover.isOpen}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          activeKey === undefined ? undefined : optionId(activeKey)
        }
        placeholder="Search"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value)
          setActiveKey(undefined)
        }}
        onKeyDown={moveActive}
        {...stylex.props(
          menu.searchInput,
          native ? s.nativeSearchInput : s.searchInput,
        )}
      />
    </label>
  ) : null
  const triggerSummary = (
    <>
      {selectedGroup === undefined ? null : (
        <span aria-hidden="true" {...stylex.props(s.triggerMark)}>
          <PluginMark
            size={14}
            image={selectedGroup.image}
            monogram={selectedGroup.monogram}
          />
        </span>
      )}
      <span {...stylex.props(menu.summary)}>{summary}</span>
    </>
  )
  return (
    <>
      <button
        ref={(element) => {
          triggerRef.current = element
          popover.triggerRef(element)
        }}
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${summary}`}
        aria-haspopup="listbox"
        aria-expanded={popover.isOpen}
        aria-controls={popover.id}
        onClick={popover.toggle}
        onKeyDown={(event) => {
          if (
            (event.key === "ArrowDown" || event.key === "ArrowUp") &&
            !popover.isOpen
          ) {
            event.preventDefault()
            popover.show()
          }
        }}
        {...(triggerRow === undefined
          ? stylex.props(
              menu.trigger,
              presentation === "settings" && p0.glassChip,
              presentation === "settings" && p0.glassPressable,
              presentation === "settings" ? menu.pageTrigger : s.fieldTrigger,
              popover.isOpen && presentation === "settings" && p0.glassOpen,
            )
          : stylex.props(triggerRow.xstyle))}
      >
        {triggerRow === undefined ? (
          <>
            {triggerSummary}
            <span aria-hidden="true" {...stylex.props(menu.triggerIcon)}>
              <Icon name="select" size={14} tone="inherit" />
            </span>
          </>
        ) : (
          triggerRow.content(triggerSummary)
        )}
      </button>
      {popover.render(
        railed ? (
          <div {...stylex.props(s.body)}>
            <div {...stylex.props(s.rail)} role="group" aria-label="Harnesses">
              {railButton({
                key: ALL,
                name: "All",
                mark: <Icon name="grid" size={16} tone="inherit" />,
              })}
              <span aria-hidden="true" {...stylex.props(s.railDivider)} />
              {shownGroups.map((group) =>
                railButton({
                  key: group.id,
                  name: group.name,
                  mark: (
                    <PluginMark
                      size={24}
                      image={group.image}
                      monogram={group.monogram}
                    />
                  ),
                }),
              )}
            </div>
            <div {...stylex.props(s.pane)}>
              {search}
              {list}
            </div>
          </div>
        ) : (
          <div {...stylex.props(s.plainBody)}>
            {search}
            {list}
          </div>
        ),
        { placement: "below", alignment: "end", offset: 6 },
      )}
    </>
  )
}
