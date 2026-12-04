import * as stylex from "@stylexjs/stylex"
import { styles } from "#components/app-sidebar/app-sidebar.stylex"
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
import { useCallback, useState } from "react"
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

export type AppSidebarProps = {
  readonly items: ReadonlyArray<AppSidebarItem>
  readonly pinnedItemId?: string
  readonly selectedItemId: string | undefined
  readonly onSelectItem: (itemId: string) => void
  readonly onPreviewItem?: (itemId: string) => void
  readonly onCreate?: () => void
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
  onCreate,
  showShortcuts,
  titlebarInset,
  width,
  focusSearch = false,
  onSearchFocus,
}: AppSidebarProps) {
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
  return (
    <Sidebar
      label="Spaces"
      titlebarInset={titlebarInset}
      width={width}
      header={null}
      searchPosition="top"
      search={
        <Stack direction="row" align="center" gap="tight">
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
      {pinnedItem ? (
        <button
          {...stylex.props(
            styles.pinned,
            pinnedItem.id === selectedItemId && styles.pinnedSelected,
          )}
          type="button"
          aria-current={pinnedItem.id === selectedItemId ? "page" : undefined}
          aria-label={pinnedItem.label}
          onClick={() => onSelectItem(pinnedItem.id)}
          onPointerEnter={() => onPreviewItem?.(pinnedItem.id)}
          onFocus={() => onPreviewItem?.(pinnedItem.id)}
        >
          <span {...stylex.props(styles.avatar)}>
            <Avatar
              name={pinnedItem.label}
              src={pinnedItem.avatar}
              size="pinned"
              decorative
            />
            {pinnedItem.signal ? (
              <span
                {...stylex.props(
                  styles.signal,
                  pinnedItem.signal.kind !== "running" &&
                    pinnedItem.signal.kind !== "unread" &&
                    styles.signalBadge,
                )}
              >
                {pinnedItem.signal.kind === "running" ||
                pinnedItem.signal.kind === "unread" ? (
                  <ActivityDot
                    label={pinnedItem.signal.label}
                    signal={pinnedItem.signal.kind}
                    color={pinnedItem.color}
                  />
                ) : (
                  <StatusIndicator
                    signal={pinnedItem.signal.kind}
                    label={pinnedItem.signal.label}
                  />
                )}
              </span>
            ) : null}
          </span>
          <Text
            size="label"
            tone={pinnedItem.id === selectedItemId ? "base" : "muted"}
            truncate
          >
            {pinnedItem.label}
          </Text>
          {showShortcuts && pinnedItem.shortcut ? (
            <span {...stylex.props(styles.shortcut)}>
              <ShortcutHint keys={pinnedItem.shortcut} />
            </span>
          ) : null}
        </button>
      ) : null}
      {remainingItems.map((item) => (
        <NavigationRow
          key={item.id}
          size="large"
          label={item.label}
          avatar={item.avatar}
          description={item.description}
          timestamp={item.timestamp}
          shortcut={item.shortcut}
          showShortcut={showShortcuts}
          selected={item.id === selectedItemId}
          signal={item.signal}
          runningIndicator="avatar"
          activityColor={item.color}
          onPress={() => onSelectItem(item.id)}
          onPreview={() => onPreviewItem?.(item.id)}
        />
      ))}
      {matchingItems.length === 0 ? (
        <Text tone="muted">No spaces found</Text>
      ) : null}
    </Sidebar>
  )
}
