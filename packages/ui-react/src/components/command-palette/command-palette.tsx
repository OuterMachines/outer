import { styles as pill } from "#internal/presentation/category-pill.stylex"
import { Avatar } from "#components/avatar/avatar"
import { Icon } from "#components/icon/icon"
import { styles as menu } from "#internal/presentation/menu.stylex"
import { styles as s0 } from "#components/command-palette/command-palette.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { Schema } from "effect"
import type { ChangeEvent, KeyboardEvent } from "react"
import { type UiIconName } from "#icons/types"

export const CommandPaletteItemSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  avatar: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  shortcut: Schema.optional(Schema.String),
  /** Spaces show an avatar; actions show an icon and live under Actions. */
  kind: Schema.optional(Schema.Literals(["space", "action"])),
  icon: Schema.optional(Schema.String),
  keywords: Schema.optional(Schema.Array(Schema.String)),
})

export type CommandPaletteItem = Omit<
  typeof CommandPaletteItemSchema.Type,
  "icon"
> & { readonly icon?: UiIconName }

export const CommandPaletteCategorySchema = Schema.Literals([
  "all",
  "spaces",
  "actions",
])

const CATEGORY_LABEL = {
  all: "All",
  spaces: "Spaces",
  actions: "Actions",
} satisfies Readonly<Record<CommandPaletteCategory, string>>

const inCategory = (
  item: CommandPaletteItem,
  category: CommandPaletteCategory,
): boolean =>
  category === "all" ||
  (category === "actions" ? item.kind === "action" : item.kind !== "action")

export type CommandPaletteCategory = typeof CommandPaletteCategorySchema.Type

export type CommandPaletteProps = {
  readonly open: boolean
  readonly query: string
  readonly category: CommandPaletteCategory
  readonly items: ReadonlyArray<CommandPaletteItem>
  readonly selectedItemId: string | undefined
  readonly onOpenChange: (open: boolean) => void
  readonly onQueryChange: (query: string) => void
  readonly onCategoryChange: (category: CommandPaletteCategory) => void
  readonly onSelectedItemChange: (itemId: string) => void
  readonly onSelectItem: (itemId: string) => void
}

const normalized = (value: string) => value.trim().toLocaleLowerCase()

const matches = (item: CommandPaletteItem, normalizedQuery: string) =>
  [item.label, ...(item.keywords ?? [])].some((text) =>
    normalized(text).includes(normalizedQuery),
  )

// Attached only to the selected row, so React calls it once as the selection
// lands on a new element: keyboard moves keep the row inside the scroller.
const keepSelectedInView = (element: HTMLButtonElement | null) =>
  element?.scrollIntoView?.({ block: "nearest" })

export function CommandPalette({
  open,
  query,
  category,
  items,
  selectedItemId,
  onOpenChange,
  onQueryChange,
  onCategoryChange,
  onSelectedItemChange,
  onSelectItem,
}: CommandPaletteProps) {
  if (!open) return null
  const normalizedQuery = normalized(query)
  const visibleItems = items.filter(
    (item) => inCategory(item, category) && matches(item, normalizedQuery),
  )
  const selectedIndex = Math.max(
    0,
    visibleItems.findIndex((item) => item.id === selectedItemId),
  )
  const select = (itemId: string) => {
    onSelectItem(itemId)
    onOpenChange(false)
  }
  const changeQuery = (event: ChangeEvent<HTMLInputElement>) => {
    const nextQuery = event.currentTarget.value
    onQueryChange(nextQuery)
    const nextNormalized = normalized(nextQuery)
    const first = items.find(
      (item) => inCategory(item, category) && matches(item, nextNormalized),
    )
    if (first !== undefined) onSelectedItemChange(first.id)
  }
  const moveSelection = (event: KeyboardEvent<HTMLInputElement>) => {
    if (visibleItems.length === 0) return
    const control = event.ctrlKey && !event.metaKey && !event.altKey
    const key = event.key.toLowerCase()
    const down = event.key === "ArrowDown" || (control && key === "n")
    const up = event.key === "ArrowUp" || (control && key === "p")
    const direction = down ? 1 : up ? -1 : 0
    if (direction !== 0) {
      event.preventDefault()
      const nextIndex =
        (selectedIndex + direction + visibleItems.length) % visibleItems.length
      const next = visibleItems[nextIndex]
      if (next !== undefined) onSelectedItemChange(next.id)
      return
    }
    if (event.key !== "Enter") return
    event.preventDefault()
    const selected = visibleItems[selectedIndex]
    if (selected !== undefined) select(selected.id)
  }

  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      purpose="info"
      padding={0}
      width={520}
      maxHeight="min(450px, calc(100dvh - max(16px, calc(50dvh - 260px)) - 16px))"
      aria-label="Search"
      data-testid="outer-command-palette"
      xstyle={[p0.floatingCard, s0.dialog]}
    >
      <div {...stylex.props(s0.content)}>
        <label {...stylex.props(p0.glassChip, s0.search)}>
          <Icon name="search" size={16} tone="subtle" />
          <input
            {...stylex.props(s0.input)}
            type="search"
            aria-label="Search"
            placeholder="Search Spaces and actions…"
            value={query}
            autoFocus
            onChange={changeQuery}
            onKeyDown={moveSelection}
          />
        </label>
        <div
          {...stylex.props(s0.categories)}
          role="tablist"
          aria-label="Palette categories"
        >
          {(["all", "spaces", "actions"] as const).map((categoryId) => {
            const selected = category === categoryId
            return (
              <button
                key={categoryId}
                {...stylex.props(pill.base, selected && pill.selected)}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onCategoryChange(categoryId)}
              >
                {CATEGORY_LABEL[categoryId]}
              </button>
            )
          })}
        </div>
        <div {...stylex.props(s0.results)} role="listbox" aria-label="Results">
          {visibleItems.length === 0 ? (
            <p {...stylex.props(s0.empty)}>No results</p>
          ) : (
            visibleItems.map((item) => {
              const selected = item.id === selectedItemId
              return (
                <button
                  key={item.id}
                  ref={selected ? keepSelectedInView : undefined}
                  {...stylex.props(s0.row, selected && s0.rowSelected)}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => select(item.id)}
                  onPointerMove={() => onSelectedItemChange(item.id)}
                >
                  <span {...stylex.props(s0.avatarSlot)}>
                    {item.kind === "action" ? (
                      <span {...stylex.props(s0.actionIcon)} aria-hidden="true">
                        <Icon name={item.icon ?? "settings"} size={12} />
                      </span>
                    ) : (
                      <Avatar
                        name={item.label}
                        src={item.avatar}
                        size="navigation"
                        decorative
                      />
                    )}
                  </span>
                  <span {...stylex.props(s0.copy)}>
                    <span {...stylex.props(s0.title)}>{item.label}</span>
                    {item.description === undefined ? null : (
                      <span {...stylex.props(s0.description)}>
                        {item.description}
                      </span>
                    )}
                  </span>
                  {item.shortcut === undefined ? null : (
                    <kbd {...stylex.props(s0.shortcut)}>{item.shortcut}</kbd>
                  )}
                </button>
              )
            })
          )}
        </div>
        <div {...stylex.props(menu.footer)} aria-hidden="true">
          <span {...stylex.props(menu.footerHint)}>
            Navigate
            <kbd {...stylex.props(menu.key)}>↑↓</kbd>
          </span>
          <span {...stylex.props(menu.footerHint)}>
            Open
            <kbd {...stylex.props(menu.key)}>↩</kbd>
          </span>
          <span {...stylex.props(menu.footerHint)}>
            Close
            <kbd {...stylex.props(menu.key)}>esc</kbd>
          </span>
        </div>
      </div>
    </Dialog>
  )
}
