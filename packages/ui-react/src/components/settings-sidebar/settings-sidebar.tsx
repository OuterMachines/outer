import { styles as s0 } from "#components/settings-sidebar/settings-sidebar.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { NavigationRow } from "#components/navigation-row/navigation-row"
import { SearchField } from "#components/search-field/search-field"
import { SearchTrigger } from "#components/search-trigger/search-trigger"
import { SettingsIconTile } from "#components/settings-icon-tile/settings-icon-tile"
import { Sidebar } from "#components/sidebar/sidebar"
import { type UiIconName } from "#icons/types"
import type { UiKeyboardShortcut } from "#internal/presentation/types"

export interface SettingsSidebarSection {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly icon: UiIconName
}

export interface SettingsSidebarField {
  readonly id: string
  readonly title: string
}

const matches = (section: SettingsSidebarSection, filter: string): boolean => {
  const needle = filter.trim().toLowerCase()
  return (
    needle.length === 0 ||
    section.label.toLowerCase().includes(needle) ||
    section.description.toLowerCase().includes(needle)
  )
}

/**
 * The sidebar while settings are open: a filter over the sections, one row
 * per section, and a footer that returns to the Spaces list.
 */
export function SettingsSidebar({
  sections,
  dedicated = false,
  title = "Settings",
  fields,
  selectedId,
  filter,
  onFilterChange,
  onSelect,
  onSelectField,
  onBack,
  backLabel = "Spaces",
  onCreate,
  onOpenCommandPalette,
  commandPaletteShortcut,
  titlebarInset,
  width,
}: {
  readonly dedicated?: boolean
  readonly title?: string
  readonly sections: ReadonlyArray<SettingsSidebarSection>
  /** Fields per section id, matched by the filter alongside the sections. */
  readonly fields?: Readonly<
    Record<string, ReadonlyArray<SettingsSidebarField>>
  >
  readonly selectedId: string | undefined
  readonly filter: string
  readonly onFilterChange: (filter: string) => void
  readonly onSelect: (id: string) => void
  readonly onSelectField?: (section: string, field: string) => void
  readonly onBack: () => void
  readonly backLabel?: string
  readonly onCreate?: () => void
  readonly onOpenCommandPalette?: () => void
  readonly commandPaletteShortcut?: UiKeyboardShortcut
  readonly titlebarInset?: boolean
  readonly width?: number
}) {
  return (
    <Sidebar
      label={title}
      headerPresentation={dedicated ? "title" : "controls"}
      titlebarInset={titlebarInset}
      width={width}
      header={
        dedicated ? (
          <h2 {...stylex.props(s0.title)}>{title}</h2>
        ) : (
          <>
            <IconButton icon="plus" label="Create Space" onPress={onCreate} />
          </>
        )
      }
      search={
        dedicated ? undefined : (
          <SearchTrigger
            label="Search"
            shortcut={commandPaletteShortcut?.label}
            onPress={onOpenCommandPalette}
          />
        )
      }
      footer={
        dedicated ? undefined : (
          <IconButton icon="grid" label="Spaces" onPress={onBack} />
        )
      }
    >
      {dedicated ? null : (
        <button
          {...stylex.props(s0.back)}
          type="button"
          onClick={onBack}
          data-outer-settings-back=""
        >
          <Icon name="back" size={12} tone="inherit" />
          {backLabel}
        </button>
      )}
      <div {...stylex.props(s0.filter)}>
        <SearchField
          label="Search settings"
          value={filter}
          onValueChange={onFilterChange}
        />
      </div>
      {filter.trim().length === 0
        ? sections.map((section, index) => (
            <NavigationRow
              key={section.id}
              label={section.label}
              leading={<SettingsIconTile icon={section.icon} index={index} />}
              description={section.description}
              selected={section.id === selectedId}
              onPress={() => onSelect(section.id)}
            />
          ))
        : sections.flatMap((section, index) => {
            // Searching: a section stays when it or any of its fields match,
            // with the matching fields listed beneath it.
            const needle = filter.trim().toLowerCase()
            const matchingFields = (fields?.[section.id] ?? []).filter(
              (field) => field.title.toLowerCase().includes(needle),
            )
            if (!matches(section, filter) && matchingFields.length === 0) {
              return []
            }
            return [
              <div key={section.id} {...stylex.props(s0.resultGroup)}>
                <NavigationRow
                  label={section.label}
                  leading={
                    <SettingsIconTile icon={section.icon} index={index} />
                  }
                  description={section.description}
                  selected={section.id === selectedId}
                  onPress={() => onSelect(section.id)}
                />
                {matchingFields.map((field) => (
                  <button
                    key={field.id}
                    {...stylex.props(s0.resultField)}
                    type="button"
                    data-outer-settings-result=""
                    onClick={() =>
                      onSelectField === undefined
                        ? onSelect(section.id)
                        : onSelectField(section.id, field.id)
                    }
                  >
                    {field.title}
                  </button>
                ))}
              </div>,
            ]
          })}
    </Sidebar>
  )
}
