import { styles as s0 } from "#components/marketplace-page/marketplace-page.stylex"
import * as stylex from "@stylexjs/stylex"
import { type DragEvent, type ReactNode, useState } from "react"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export interface MarketplaceCategory {
  readonly id: string
  readonly label: string
}

const carriesFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer.types).includes("Files")

export function MarketplacePage({
  title,
  trailing,
  action,
  search,
  categories,
  children,
  empty,
  embedded = false,
  onDropFiles,
  side,
}: {
  readonly side?:
    | { readonly label: string; readonly content: ReactNode }
    | undefined
  readonly embedded?: boolean
  readonly onDropFiles?: ((transfer: DataTransfer) => void) | undefined
  readonly title: string
  readonly action?: ReactNode
  readonly trailing?: {
    readonly label: string
    readonly onPress: () => void
    readonly selected?: boolean
  }
  readonly search?:
    | {
        readonly label: string
        readonly value: string
        readonly onValueChange: (value: string) => void
        readonly shortcut?: string
      }
    | undefined
  readonly categories?: {
    readonly items: ReadonlyArray<MarketplaceCategory>
    readonly selected: string
    readonly onSelect: (id: string) => void
  }
  readonly children?: ReactNode
  readonly empty?: string
}) {
  const [dropping, setDropping] = useState(false)
  const overflowCategories = categories?.items.slice(6) ?? []
  const selectedOverflow = overflowCategories.find(
    (category) => category.id === categories?.selected,
  )
  const searchField =
    search === undefined ? null : (
      <label {...stylex.props(s0.search, !embedded && s0.headerSearch)}>
        <Icon name="search" size={14} tone="muted" />
        <input
          {...stylex.props(s0.searchInput)}
          type="search"
          aria-label={search.label}
          placeholder={search.label}
          value={search.value}
          onChange={(event) => search.onValueChange(event.currentTarget.value)}
        />
        {search.shortcut === undefined ? null : (
          <span {...stylex.props(s0.shortcut)} aria-hidden="true">
            {search.shortcut}
          </span>
        )}
      </label>
    )
  const trailingControl =
    trailing === undefined ? null : (
      <button
        {...stylex.props(s0.trailing, trailing.selected && s0.trailingSelected)}
        type="button"
        onClick={trailing.onPress}
        aria-pressed={trailing.selected}
      >
        {trailing.label}
        <Icon
          name={
            trailing.selected === undefined
              ? "chevron"
              : trailing.selected
                ? "check"
                : "filter"
          }
          size={10}
          tone="inherit"
        />
      </button>
    )
  const page = (
    <section
      {...stylex.props(
        s0.page,
        embedded && s0.embedded,
        onDropFiles !== undefined && s0.dropZone,
        onDropFiles !== undefined && dropping && s0.dropping,
      )}
      aria-label={title}
      onDragOver={(event) => {
        if (onDropFiles === undefined || !carriesFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "copy"
        if (!dropping) setDropping(true)
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        setDropping(false)
      }}
      onDrop={(event) => {
        setDropping(false)
        if (onDropFiles === undefined || !carriesFiles(event)) return
        event.preventDefault()
        onDropFiles(event.dataTransfer)
      }}
    >
      <header
        {...stylex.props(
          s0.column,
          s0.header,
          embedded && s0.embeddedColumn,
          embedded && s0.embeddedHeader,
        )}
      >
        <h1 {...stylex.props(s0.title)}>{title}</h1>
        <div {...stylex.props(s0.headerActions)}>
          {categories === undefined ? trailingControl : null}
          {embedded ? null : searchField}
          {embedded ? null : action}
        </div>
      </header>
      {embedded ? (
        <div {...stylex.props(s0.column, s0.embeddedSearch)}>
          {searchField}
          {action}
        </div>
      ) : null}
      {categories === undefined ? null : (
        <div
          {...stylex.props(
            s0.column,
            s0.categoryRow,
            embedded && s0.embeddedColumn,
          )}
        >
          <div
            {...stylex.props(s0.categories)}
            role="tablist"
            aria-label={`${title} categories`}
          >
            {categories.items.slice(0, 6).map((category) => {
              const selected = category.id === categories.selected
              return (
                <button
                  key={category.id}
                  {...stylex.props(s0.tab, selected && s0.tabSelected)}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => categories.onSelect(category.id)}
                >
                  {category.label}
                </button>
              )
            })}
            {overflowCategories.length > 0 ? (
              <label
                {...stylex.props(
                  s0.tab,
                  s0.more,
                  selectedOverflow !== undefined && s0.tabSelected,
                )}
              >
                <span aria-hidden="true">
                  {selectedOverflow?.label ?? "More"}
                </span>
                <Icon name="chevron-down" size={10} tone="inherit" />
                <select
                  {...stylex.props(s0.moreSelect)}
                  aria-label="More categories"
                  value={selectedOverflow?.id ?? ""}
                  onChange={(event) =>
                    categories.onSelect(event.currentTarget.value)
                  }
                >
                  <option value="" disabled>
                    More
                  </option>
                  {overflowCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          {trailingControl}
        </div>
      )}
      <div
        {...stylex.props(
          s0.column,
          s0.body,
          embedded && s0.embeddedColumn,
          embedded && s0.embeddedBody,
        )}
      >
        {empty === undefined ? (
          children
        ) : (
          <div {...stylex.props(s0.empty)}>
            <Text size="caption" tone="subtle">
              {empty}
            </Text>
          </div>
        )}
      </div>
    </section>
  )
  return side === undefined ? (
    page
  ) : (
    <div {...stylex.props(s0.split)}>
      <div {...stylex.props(s0.splitMain)}>{page}</div>
      <aside {...stylex.props(s0.side)} aria-label={side.label}>
        {side.content}
      </aside>
    </div>
  )
}
