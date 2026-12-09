import { styles as s0 } from "#components/section-sidebar/section-sidebar.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { SearchField } from "#components/search-field/search-field"
import { Sidebar } from "#components/sidebar/sidebar"
import { type UiIconName } from "#icons/types"

export interface SectionSidebarResult {
  readonly id: string
  readonly label: string
}

export interface SectionSidebarItem {
  readonly id: string
  readonly label: string
  readonly icon?: UiIconName
  readonly leading?: ReactNode
  readonly keywords?: string
  readonly results?: ReadonlyArray<SectionSidebarResult>
}

export interface SectionSidebarGroup {
  readonly id: string
  readonly label?: string
  readonly items: ReadonlyArray<SectionSidebarItem>
}

const includes = (text: string | undefined, needle: string): boolean =>
  text !== undefined && text.toLowerCase().includes(needle)

export function SectionSidebar({
  title,
  groups,
  selectedId,
  onSelect,
  onSelectResult,
  search,
  titlebarInset,
  width,
}: {
  readonly title: string
  readonly groups: ReadonlyArray<SectionSidebarGroup>
  readonly selectedId: string | undefined
  readonly onSelect: (id: string) => void
  readonly onSelectResult?: (item: string, result: string) => void
  readonly search: {
    readonly label: string
    readonly value: string
    readonly onValueChange: (value: string) => void
  }
  readonly titlebarInset?: boolean
  readonly width?: number
}) {
  const needle = search.value.trim().toLowerCase()
  const shown = groups
    .map((group) => ({
      ...group,
      items: group.items.flatMap((item) => {
        if (needle.length === 0) return [{ item, results: [] }]
        const results = (item.results ?? []).filter((result) =>
          includes(result.label, needle),
        )
        return includes(item.label, needle) ||
          includes(item.keywords, needle) ||
          results.length > 0
          ? [{ item, results }]
          : []
      }),
    }))
    .filter((group) => group.items.length > 0)
  return (
    <div {...stylex.props(s0.panel)}>
      <Sidebar
        label={title}
        headerPresentation="title"
        titlebarInset={titlebarInset}
        width={width}
        header={
          <h2
            {...stylex.props(
              s0.title,
              titlebarInset ? s0.nativeTitle : s0.webTitle,
            )}
          >
            {title}
          </h2>
        }
        searchPosition="top"
        search={
          <SearchField
            label={search.label}
            value={search.value}
            onValueChange={search.onValueChange}
          />
        }
      >
        {shown.length === 0 ? (
          <p {...stylex.props(s0.empty)}>No matches</p>
        ) : (
          shown.map((group, index) => (
            <div
              key={group.id}
              {...stylex.props(s0.group, index > 0 && s0.laterGroup)}
              role="group"
              aria-label={group.label}
            >
              {group.label === undefined ? null : (
                <h3 {...stylex.props(s0.groupLabel)}>{group.label}</h3>
              )}
              {group.items.map(({ item, results }) => [
                <button
                  key={item.id}
                  {...stylex.props(
                    s0.row,
                    item.id === selectedId && s0.selectedRow,
                    item.id === selectedId && p0.glassThumb,
                  )}
                  type="button"
                  aria-current={item.id === selectedId ? "page" : undefined}
                  onClick={() => onSelect(item.id)}
                >
                  <span {...stylex.props(s0.leading)} aria-hidden="true">
                    {item.leading ??
                      (item.icon === undefined ? null : (
                        <Icon name={item.icon} size={16} tone="inherit" />
                      ))}
                  </span>
                  <span {...stylex.props(s0.label)}>{item.label}</span>
                </button>,
                ...results.map((result) => (
                  <button
                    key={`${item.id}:${result.id}`}
                    {...stylex.props(s0.result)}
                    type="button"
                    onClick={() =>
                      onSelectResult === undefined
                        ? onSelect(item.id)
                        : onSelectResult(item.id, result.id)
                    }
                  >
                    {result.label}
                  </button>
                )),
              ])}
            </div>
          ))
        )}
      </Sidebar>
    </div>
  )
}
