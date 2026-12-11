import { CommandPalette } from "#components/command-palette/command-palette"
import type {
  CommandPaletteCategory,
  CommandPaletteItem,
} from "#components/command-palette/command-palette"
import {
  AppSidebar,
  type AppSidebarItem,
} from "#components/app-sidebar/app-sidebar"
import {
  type WorkspaceDrawer,
  WorkspaceLayout,
} from "#components/workspace-layout/workspace-layout"
import { SidebarResizeHandle } from "#components/sidebar-resize-handle/sidebar-resize-handle"
import {
  DEFAULT_APP_SIDEBAR_WIDTH_PX,
  MAXIMUM_APP_SIDEBAR_WIDTH_PX,
  MINIMUM_APP_SIDEBAR_WIDTH_PX,
} from "@outer/design-contract"
import { useState, type ReactNode } from "react"

const MAXIMUM_SPACES_SIDEBAR_WIDTH_PX = 280

const clampSidebarWidth = (width: number, maximum: number) =>
  Math.min(maximum, Math.max(MINIMUM_APP_SIDEBAR_WIDTH_PX, width))

export type AppFrameProps = {
  readonly items: ReadonlyArray<AppSidebarItem>
  readonly pinnedItemId?: string
  readonly children?: ReactNode
  readonly navigationRail?:
    | ReactNode
    | ((spaces: ReactNode, expanded: boolean) => ReactNode)
  readonly spaceNavigation?: {
    readonly label: string
    readonly expanded: boolean
    readonly onPress: () => void
  }
  readonly sidebarPeek?: boolean
  readonly onSidebarPeekEnd?: () => void
  readonly sidebarRevealed?: boolean
  readonly onSidebarRevealEnd?: () => void
  readonly drawer?: WorkspaceDrawer
  readonly sidebar?: (frame: { readonly width: number }) => ReactNode
  readonly pageSidebar?: ReactNode
  readonly initialSelectedItemId?: string
  readonly selectedItemId?: string
  readonly surface?: "canvas" | "material"
  readonly onCreate?: () => void
  readonly onSelectItem?: (itemId: string) => void
  readonly onPreviewItem?: (itemId: string) => void
  readonly onReorderItems?: (itemIds: ReadonlyArray<string>) => void
  readonly showSpaceShortcuts?: boolean
  readonly titlebarInset?: boolean
  readonly initialSidebarWidth?: number
  readonly onSidebarWidthChange?: (width: number) => void
  readonly sidebarOpen?: boolean
  readonly hideSidebar?: boolean
  readonly onCollapseSidebar?: () => void
  readonly focusSidebarSearch?: boolean
  readonly onSidebarSearchFocus?: () => void
  readonly commandPalette?: {
    /** Replaces the Spaces as the palette's items, for actions alongside. */
    readonly items?: ReadonlyArray<CommandPaletteItem>
    readonly open: boolean
    readonly query: string
    readonly category: CommandPaletteCategory
    readonly selectedItemId: string | undefined
    readonly onOpenChange: (open: boolean) => void
    readonly onQueryChange: (query: string) => void
    readonly onCategoryChange: (category: CommandPaletteCategory) => void
    readonly onSelectedItemChange: (itemId: string) => void
  }
}

type SidebarWidthState = {
  readonly source: number
  readonly value: number
}

export function AppFrame({
  items,
  pinnedItemId,
  children,
  navigationRail,
  spaceNavigation,
  sidebarPeek = false,
  onSidebarPeekEnd,
  sidebarRevealed = false,
  onSidebarRevealEnd,
  drawer,
  initialSelectedItemId,
  selectedItemId: controlledSelectedItemId,
  surface = "material",
  onCreate,
  onSelectItem,
  onPreviewItem,
  onReorderItems,
  sidebar,
  pageSidebar,
  showSpaceShortcuts,
  titlebarInset,
  initialSidebarWidth = DEFAULT_APP_SIDEBAR_WIDTH_PX,
  onSidebarWidthChange,
  sidebarOpen = false,
  hideSidebar = false,
  onCollapseSidebar,
  focusSidebarSearch,
  onSidebarSearchFocus,
  commandPalette,
}: AppFrameProps) {
  const maximumSidebarWidth =
    sidebar === undefined
      ? MAXIMUM_SPACES_SIDEBAR_WIDTH_PX
      : MAXIMUM_APP_SIDEBAR_WIDTH_PX
  const [sidebarWidthState, setSidebarWidthState] = useState<SidebarWidthState>(
    () => ({
      source: initialSidebarWidth,
      value: clampSidebarWidth(initialSidebarWidth, maximumSidebarWidth),
    }),
  )
  const sidebarWidth =
    sidebarWidthState.source === initialSidebarWidth
      ? clampSidebarWidth(sidebarWidthState.value, maximumSidebarWidth)
      : clampSidebarWidth(initialSidebarWidth, maximumSidebarWidth)
  const setSidebarWidth = (value: number) =>
    setSidebarWidthState({ source: initialSidebarWidth, value })
  const [localSelectedItemId, setLocalSelectedItemId] = useState(
    initialSelectedItemId ?? items[0]?.id,
  )
  const selectedItemId = controlledSelectedItemId ?? localSelectedItemId

  const docked = pageSidebar === undefined && sidebarOpen

  // The Spaces float over the frame while peeked: over a collapsed Spaces
  // sidebar, and over a page's own sidebar so any page can jump to a Space.
  const spacesPeek = sidebar === undefined && sidebarPeek && !docked

  const selectItem = (itemId: string) => {
    if (controlledSelectedItemId === undefined) {
      setLocalSelectedItemId(itemId)
    }
    onSidebarPeekEnd?.()
    onSidebarRevealEnd?.()
    drawer?.onOpenChange(false)
    onSelectItem?.(itemId)
  }

  const spaceProps = {
    items,
    pinnedItemId,
    selectedItemId,
    onSelectItem: selectItem,
    onPreviewItem,
    onReorderItems,
    onCreate,
    showShortcuts: showSpaceShortcuts,
  }
  const expandedRail =
    typeof navigationRail === "function" && docked && sidebar === undefined
  const spaces = (
    <AppSidebar
      {...spaceProps}
      titlebarInset={titlebarInset}
      width={sidebarWidth}
      onCollapse={onCollapseSidebar}
      focusSearch={sidebarOpen && focusSidebarSearch}
      onSearchFocus={onSidebarSearchFocus}
    />
  )
  const icons = (
    <AppSidebar
      {...spaceProps}
      rail
      selectedItemId={pageSidebar === undefined ? selectedItemId : undefined}
    />
  )
  const showSeparateSidebar = spacesPeek || (docked && !expandedRail)
  return (
    <>
      <WorkspaceLayout
        navigationRail={
          typeof navigationRail === "function"
            ? navigationRail(expandedRail ? spaces : icons, expandedRail)
            : navigationRail
        }
        navigationRailExpanded={expandedRail}
        hideSidebar={hideSidebar}
        spaceNavigation={spaceNavigation}
        surface={surface}
        titlebarInset={titlebarInset}
        pageSidebar={pageSidebar}
        sidebarOverlay={spacesPeek}
        onSidebarPeekEnd={onSidebarPeekEnd}
        sidebarRevealed={sidebarRevealed}
        onSidebarRevealEnd={onSidebarRevealEnd}
        drawer={drawer}
        sidebar={
          !showSeparateSidebar
            ? undefined
            : sidebar === undefined
              ? spaces
              : sidebar({ width: sidebarWidth })
        }
        sidebarResizeHandle={
          docked ? (
            <SidebarResizeHandle
              value={sidebarWidth}
              minimum={MINIMUM_APP_SIDEBAR_WIDTH_PX}
              maximum={maximumSidebarWidth}
              onValueChange={setSidebarWidth}
              onValueCommit={onSidebarWidthChange}
            />
          ) : undefined
        }
      >
        {children}
      </WorkspaceLayout>
      {commandPalette === undefined ? null : (
        <CommandPalette
          open={commandPalette.open}
          query={commandPalette.query}
          category={commandPalette.category}
          items={commandPalette.items ?? items}
          selectedItemId={commandPalette.selectedItemId}
          onOpenChange={commandPalette.onOpenChange}
          onQueryChange={commandPalette.onQueryChange}
          onCategoryChange={commandPalette.onCategoryChange}
          onSelectedItemChange={commandPalette.onSelectedItemChange}
          onSelectItem={selectItem}
        />
      )}
    </>
  )
}
