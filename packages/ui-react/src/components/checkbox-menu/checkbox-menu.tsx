import { usePopover } from "@astryxdesign/core/Popover"
import * as stylex from "@stylexjs/stylex"
import { useId, useRef, useState, type KeyboardEvent } from "react"
import { styles as s } from "#components/checkbox-menu/checkbox-menu.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Icon } from "#components/icon/icon"

export type CheckboxMenuChoice = {
  readonly value: string
  readonly label: string
  readonly description?: string
  readonly checked: boolean
  readonly disabled?: boolean
}

type MenuRow =
  | { readonly kind: "all" }
  | { readonly kind: "choice"; readonly choice: CheckboxMenuChoice }

const SELECT_ALL_KEY = "all"

export function CheckboxMenu({
  label,
  choices,
  disabled,
  selectAllLabel,
  presentation = "settings",
  onValuesChange,
}: {
  readonly label: string
  readonly choices: ReadonlyArray<CheckboxMenuChoice>
  readonly disabled?: boolean
  readonly selectAllLabel?: string
  readonly presentation?: "settings" | "settings-page" | "filter"
  readonly onValuesChange: (values: ReadonlyArray<string>) => void
}) {
  const id = useId()
  const listId = `${id}-list`
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [query, setQuery] = useState("")
  const [activeKey, setActiveKey] = useState<string>()
  const popover = usePopover({
    role: "none",
    hasCloseButton: false,
    hasSurface: false,
    onHide: () => {
      setQuery("")
      setActiveKey(undefined)
      triggerRef.current?.focus()
    },
    xstyle: s.popover,
  })

  const checked = choices.filter((choice) => choice.checked)
  const enabled = choices.filter((choice) => !choice.disabled)
  const allChecked = enabled.length > 0 && enabled.every((c) => c.checked)
  const someChecked = enabled.some((choice) => choice.checked)
  const needle = query.trim().toLowerCase()
  const shown = choices.filter(
    (choice) =>
      needle === "" ||
      choice.label.toLowerCase().includes(needle) ||
      (choice.description?.toLowerCase().includes(needle) ?? false),
  )
  const rows: ReadonlyArray<MenuRow> = [
    ...(selectAllLabel !== undefined && needle === "" && enabled.length > 0
      ? [{ kind: "all" as const }]
      : []),
    ...shown.map((choice) => ({ kind: "choice" as const, choice })),
  ]
  const rowKey = (row: MenuRow) =>
    row.kind === "all" ? SELECT_ALL_KEY : `choice:${row.choice.value}`
  const rowDisabled = (row: MenuRow) =>
    row.kind === "choice" && row.choice.disabled === true
  const optionId = (key: string) => `${id}-${key}`
  const navigable = rows.filter((row) => !rowDisabled(row))
  const active = navigable.find((row) => rowKey(row) === activeKey)

  const filter = presentation === "filter"
  const summary =
    checked.length === 0
      ? filter
        ? "Filter"
        : "None"
      : checked.length === choices.length && selectAllLabel !== undefined
        ? selectAllLabel
        : checked.length <= 2
          ? checked.map((choice) => choice.label).join(", ")
          : `${checked.length} of ${choices.length}`

  const toggle = (row: MenuRow) => {
    if (rowDisabled(row)) return
    if (row.kind === "all") {
      onValuesChange(
        choices
          .filter((choice) => (choice.disabled ? choice.checked : !allChecked))
          .map((choice) => choice.value),
      )
      return
    }
    onValuesChange(
      choices
        .filter((choice) =>
          choice.value === row.choice.value ? !choice.checked : choice.checked,
        )
        .map((choice) => choice.value),
    )
  }

  const moveActive = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      if (active) toggle(active)
      return
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return
    if (navigable.length === 0) return
    event.preventDefault()
    const current = active ? navigable.indexOf(active) : -1
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? navigable.length - 1
          : event.key === "ArrowDown"
            ? (current + 1) % navigable.length
            : current <= 0
              ? navigable.length - 1
              : current - 1
    const row = navigable[next]
    if (row === undefined) return
    const key = rowKey(row)
    setActiveKey(key)
    document.getElementById(optionId(key))?.scrollIntoView({ block: "nearest" })
  }

  const box = (state: "on" | "off" | "mixed") => (
    <span
      aria-hidden="true"
      {...stylex.props(s.box, state !== "off" && s.checkedBox)}
    >
      {state === "on" ? (
        <Icon name="check" size={12} tone="inherit" />
      ) : state === "mixed" ? (
        <Icon name="minus" size={12} tone="inherit" />
      ) : null}
    </span>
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
        aria-label={
          filter && checked.length === 0 ? label : `${label}: ${summary}`
        }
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
        {...stylex.props(
          s.trigger,
          p0.glassChip,
          p0.glassPressable,
          presentation === "settings-page" && s.pageTrigger,
          filter && s.filterTrigger,
          popover.isOpen && p0.glassOpen,
        )}
      >
        {filter ? (
          <span aria-hidden="true" {...stylex.props(s.triggerIcon)}>
            <Icon name="filter" size={14} tone="inherit" />
          </span>
        ) : null}
        <span {...stylex.props(s.summary)}>{summary}</span>
        <span aria-hidden="true" {...stylex.props(s.triggerIcon)}>
          <Icon name="select" size={14} tone="inherit" />
        </span>
      </button>
      {popover.render(
        <>
          <label {...stylex.props(s.search)}>
            <Icon name="search" size={14} tone="inherit" />
            <input
              type="search"
              role="combobox"
              aria-label={`Search ${label.toLowerCase()}`}
              aria-expanded={popover.isOpen}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                active ? optionId(rowKey(active)) : undefined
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
              {...stylex.props(s.searchInput)}
            />
          </label>
          <div
            id={listId}
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
            {...stylex.props(s.list)}
          >
            {rows.length === 0 ? (
              <div role="presentation" {...stylex.props(s.empty)}>
                {needle === "" ? "Nothing to choose" : "No matches"}
              </div>
            ) : (
              rows.map((row) => {
                const key = rowKey(row)
                const isDisabled = rowDisabled(row)
                const state =
                  row.kind === "all"
                    ? allChecked
                      ? "on"
                      : someChecked
                        ? "mixed"
                        : "off"
                    : row.choice.checked
                      ? "on"
                      : "off"
                return (
                  <div
                    key={key}
                    id={optionId(key)}
                    role="option"
                    aria-selected={state === "on"}
                    aria-disabled={isDisabled || undefined}
                    onPointerMove={() => {
                      if (!isDisabled && activeKey !== key) setActiveKey(key)
                    }}
                    onPointerLeave={() => setActiveKey(undefined)}
                    onClick={() => toggle(row)}
                    {...stylex.props(
                      s.option,
                      row.kind === "all" && s.allOption,
                      key === activeKey && s.activeOption,
                      isDisabled && s.disabledOption,
                    )}
                  >
                    {box(state)}
                    <span {...stylex.props(s.label)}>
                      {row.kind === "all" ? selectAllLabel : row.choice.label}
                    </span>
                    {row.kind === "choice" && row.choice.description ? (
                      <span {...stylex.props(s.description)}>
                        {row.choice.description}
                      </span>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>
        </>,
        { placement: "below", alignment: "end", offset: 6 },
      )}
    </>
  )
}
