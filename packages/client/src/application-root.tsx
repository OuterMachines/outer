import { useProjection, type Projection } from "@outer/constellation"
import {
  ReactDomSurfaceResidenceHost,
  type ReactDomSurfaceResidence,
  useModifierKeyHeld,
  useResource,
} from "@outer/constellation/react-dom"
import {
  AppFrame,
  NavigationRail,
  AppLoadingScreen,
  ConnectionNotice,
  SectionSidebar,
  SettingsIconTile,
  SettingsShell,
  type SettingsSidebarSection,
  WindowBackground,
} from "@outer/ui-react"
import { DEFAULT_APP_SIDEBAR_WIDTH_PX } from "@outer/design-contract"
import { useRef, useState, type ReactNode } from "react"

import {
  type OuterClientGateState,
  OuterClientGateStateSchema,
} from "#internal/client-gate"
import {
  type OuterClientApplicationAppearanceBinding,
  OuterClientApplicationAppearanceProviders,
} from "#internal/application-appearance"
import { OuterClientRoutePresentationOverlayOutlet } from "#internal/route-presentation"
import type { OuterClientConnectionNotice } from "#internal/host-connectivity"
import { ClientRouteCatalogShell } from "#route-catalog-shell"
import { APP_SETTINGS_SEARCH_INDEX } from "#internal/app-settings-contract"
import { OuterAccountFoldersSidebar } from "#account-folders"
import { useAppSettingsNavigation } from "#admin-settings"
import { useOuterUpdatesRailAction } from "#outer-updates"
import { OuterComputersSidebar } from "#computers"
import { OuterPluginsSidebar } from "#plugins"
import {
  OuterSpaceThreadResource,
  SpaceDocumentsResource,
  rememberSpaceThreadTranscript,
} from "#internal/space-thread"
import type { OuterCommandPaletteState } from "#internal/command-palette"
import { useOuterClientCommandChord } from "#internal/command-shortcut-presentation"
import {
  OuterClientRootSurfaceId,
  type OuterClientSpaceCatalog,
} from "#internal/client-root-contract"

// The settings navigation, in the mock's order. Ids are route sections.
export const APP_SETTINGS_NAVIGATION: ReadonlyArray<SettingsSidebarSection> = [
  {
    id: "general",
    label: "General",
    description: "Startup, behavior, and updates",
    icon: "settings",
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme, type, and motion",
    icon: "moon",
  },
  {
    id: "agent-runtimes",
    label: "Agents",
    description: "Harnesses, logins, models, dictation and images",
    icon: "chip",
  },
  {
    id: "accounts",
    label: "Accounts",
    description: "Google, GitHub and other accounts plugins use",
    icon: "person",
  },
  {
    id: "usage",
    label: "Usage",
    description: "Tokens and cost by Space",
    icon: "activity",
  },
  {
    id: "vault",
    label: "Vault",
    description: "Saved logins, tokens, and secrets",
    icon: "lock",
  },
  {
    id: "keyboard",
    label: "Keyboard shortcuts",
    description: "Commands and navigation keys",
    icon: "keyboard",
  },
]

export const PINNED_SPACE_ID = "outer"
const LEADING_PRELOADED_SPACES = 3
const HOVERED_PRELOADED_SPACES = 3
const HOVER_PRELOAD_DELAY_MS = 60

// Keeps a Space's transcript observed so opening it draws at once, and hands
// what it publishes to the Space view in case that view mounts before its own
// observation has caught up.
const SpacePreload = ({ space }: { readonly space: string }) => {
  const spaceThread = useResource(OuterSpaceThreadResource, {
    version: 1,
    space,
  })
  if (spaceThread.status === "ready" || spaceThread.status === "refreshing") {
    rememberSpaceThreadTranscript(space, spaceThread.value)
  }
  useResource(SpaceDocumentsResource, { space })
  return null
}

const SpacePreloads = ({
  spaces,
  selected,
}: {
  readonly spaces: ReadonlyArray<string>
  readonly selected: string | undefined
}) => {
  const lead =
    selected !== undefined && spaces.includes(selected)
      ? selected
      : (spaces[0] ?? "")
  const leadVoice = useResource(OuterSpaceThreadResource, {
    version: 1,
    space: lead,
  })
  const [leadDrawn, setLeadDrawn] = useState(false)
  if (
    !leadDrawn &&
    (leadVoice.status === "ready" || leadVoice.status === "refreshing")
  )
    setLeadDrawn(true)
  return (leadDrawn ? spaces : [lead]).map((space) => (
    <SpacePreload key={space} space={space} />
  ))
}

export function OuterClientApplicationRoot(props: {
  readonly items?: OuterClientSpaceCatalog
  readonly defaultSpaceId?: string
  readonly onOpenDefaultSpace?: () => void
  readonly onOpenSettings?: () => void
  readonly onCreate?: () => void
  readonly onReorderItems?: (itemIds: ReadonlyArray<string>) => void
  readonly creationDialog?: ReactNode
  readonly folders?: {
    readonly open: boolean
    readonly onOpen: () => void
    readonly kind: string
    readonly onSelectKind: (kind: string) => void
    readonly content: ReactNode
  }
  readonly settingsShortcut?: { readonly label: string; readonly aria: string }
  /** Present while a settings route is open: the sidebar navigates sections. */
  readonly settings?: {
    readonly section: string
    readonly onSelectSection: (section: string) => void
    readonly onSelectField: (section: string, field: string) => void
  }
  readonly computers?: {
    readonly selectedId: string
    readonly onSelectConfigure: () => void
    readonly onSelectComputer: (id: string) => void
  }
  readonly plugins?: {
    readonly selectedId: string
    readonly onSelectMarketplace: () => void
    readonly onSelectInstalled: (id: string) => void
  }
  readonly spaceSettingsOpen?: boolean
  readonly appSidebarWidthPx?: number
  readonly onAppSidebarWidthChange?: (width: number) => void
  readonly appSidebarOpen?: boolean
  readonly hideSidebar?: boolean
  readonly onToggleSpaces?: () => void
  readonly onOpenSpaces?: () => void
  readonly sidebarShortcut?: { readonly label: string; readonly aria: string }
  readonly commandPaletteShortcut?: string
  readonly commandPaletteShortcutKeys?: {
    readonly label: string
    readonly aria: string
  }
  readonly selectedItemId?: string
  readonly commandPalette?: {
    readonly items?: ReadonlyArray<import("@outer/ui-react").CommandPaletteItem>
    readonly state: OuterCommandPaletteState
    readonly open: () => void
    readonly close: () => void
    readonly setQuery: (query: string) => void
    readonly setCategory: (
      category: import("@outer/ui-react").CommandPaletteCategory,
    ) => void
    readonly setHighlightedItem: (itemId: string) => void
    readonly selectItem: (itemId: string) => void
  }
}) {
  // The Space badges show while the Space shortcuts' own modifiers are held:
  // ⌘ by default, ⌃ in Safari, which keeps ⌘1–9 for itself, or whichever
  // modifier the person chose.
  const spaceChord = useOuterClientCommandChord("space.switch.1")
  const metaHeld = useModifierKeyHeld("meta")
  const controlHeld = useModifierKeyHeld("control")
  const altHeld = useModifierKeyHeld("alt")
  const spaceShortcutsHeld =
    spaceChord === undefined
      ? metaHeld
      : (spaceChord.meta || spaceChord.control || spaceChord.alt) &&
        spaceChord.meta === metaHeld &&
        spaceChord.control === controlHeld &&
        spaceChord.alt === altHeld
  const [settingsFilter, setSettingsFilter] = useState("")
  const sidebarOpen = props.appSidebarOpen ?? false
  const [sidebarPeek, setSidebarPeek] = useState(false)
  const [sidebarRevealed, setSidebarRevealed] = useState(false)
  const [focusSidebarSearch, setFocusSidebarSearch] = useState(false)
  const items = props.items ?? []
  const [hoveredSpaces, setHoveredSpaces] = useState<ReadonlyArray<string>>([])
  const hoverPreload = useRef<ReturnType<typeof setTimeout>>(undefined)
  const preloadHoveredSpace = (space: string) => {
    clearTimeout(hoverPreload.current)
    hoverPreload.current = setTimeout(
      () =>
        setHoveredSpaces((current) =>
          current[0] === space
            ? current
            : [space, ...current.filter((entry) => entry !== space)].slice(
                0,
                HOVERED_PRELOADED_SPACES,
              ),
        ),
      HOVER_PRELOAD_DELAY_MS,
    )
  }
  const preloadedSpaces = [
    ...new Set([
      ...[
        ...items.filter((item) => item.id === PINNED_SPACE_ID),
        ...items.filter((item) => item.id !== PINNED_SPACE_ID),
      ]
        .slice(0, LEADING_PRELOADED_SPACES)
        .map((item) => item.id),
      ...hoveredSpaces.filter((space) =>
        items.some((item) => item.id === space),
      ),
    ]),
  ]
  const settings = props.settings
  const plugins = props.plugins
  const computers = props.computers
  const settingsNavigation = useAppSettingsNavigation(APP_SETTINGS_NAVIGATION)
  const outerUpdates = useOuterUpdatesRailAction()
  const folders = props.folders
  const page =
    computers !== undefined
      ? "Computers"
      : plugins !== undefined
        ? "Plugins"
        : settings !== undefined
          ? "Settings"
          : folders?.open
            ? "Folders"
            : undefined
  const [previousPage, setPreviousPage] = useState(page)
  if (previousPage !== page) {
    setPreviousPage(page)
    setSidebarPeek(false)
  }
  const routeKey = [
    page ?? "",
    settings?.section ?? "",
    plugins?.selectedId ?? "",
    computers?.selectedId ?? "",
    folders?.open ? folders.kind : "",
    props.selectedItemId ?? "",
  ].join("\n")
  const spacesRouteKey = ["", "", "", "", "", props.selectedItemId ?? ""].join(
    "\n",
  )
  const [drawerRoute, setDrawerRoute] = useState<string>()
  const drawerOpen = drawerRoute === routeKey
  const closeDrawer = () => setDrawerRoute(undefined)
  const closingDrawer =
    <Parameters extends ReadonlyArray<unknown>>(
      action: (...parameters: Parameters) => void,
    ) =>
    (...parameters: Parameters) => {
      closeDrawer()
      action(...parameters)
    }
  const sidebarHidden =
    props.hideSidebar === true && page === undefined && !drawerOpen
  const spacesDocked = (sidebarOpen || drawerOpen) && !sidebarHidden
  const spacesFloating = sidebarPeek || sidebarRevealed
  const [previousSidebarHidden, setPreviousSidebarHidden] =
    useState(sidebarHidden)
  if (previousSidebarHidden !== sidebarHidden) {
    setPreviousSidebarHidden(sidebarHidden)
    setSidebarPeek(false)
    setSidebarRevealed(false)
  }
  const [previousSidebarOpen, setPreviousSidebarOpen] = useState(sidebarOpen)
  if (previousSidebarOpen !== sidebarOpen) {
    setPreviousSidebarOpen(sidebarOpen)
    setSidebarPeek(false)
    if (sidebarHidden) setSidebarRevealed(!spacesFloating)
  }
  const pageSidebarWidth =
    props.appSidebarWidthPx ?? DEFAULT_APP_SIDEBAR_WIDTH_PX
  const defaultSpaceName = items
    .find((item) => item.id === props.defaultSpaceId)
    ?.label.trim()
  const desktop =
    document.documentElement.getAttribute("data-outer-platform") === "desktop"
  return (
    <SettingsShell>
      <WindowBackground label="Outer" testId="outer-client-application-root">
        <AppFrame
          items={items}
          pinnedItemId={PINNED_SPACE_ID}
          initialSelectedItemId={items[0]?.id}
          selectedItemId={props.selectedItemId}
          onSelectItem={props.commandPalette?.selectItem}
          onPreviewItem={preloadHoveredSpace}
          onReorderItems={props.onReorderItems}
          onCreate={
            props.onCreate === undefined
              ? undefined
              : closingDrawer(props.onCreate)
          }
          surface={desktop ? "material" : "canvas"}
          titlebarInset={desktop}
          initialSidebarWidth={
            props.appSidebarWidthPx ?? DEFAULT_APP_SIDEBAR_WIDTH_PX
          }
          onSidebarWidthChange={props.onAppSidebarWidthChange}
          sidebarOpen={spacesDocked}
          hideSidebar={sidebarHidden}
          focusSidebarSearch={focusSidebarSearch}
          onSidebarSearchFocus={() => {
            // A page's peeked Spaces search in place instead of leaving it.
            if (page !== undefined || sidebarHidden) return
            setFocusSidebarSearch(!sidebarOpen)
            if (!sidebarOpen) props.onOpenSpaces?.()
          }}
          sidebarPeek={sidebarPeek || (sidebarHidden && sidebarRevealed)}
          sidebarRevealed={sidebarRevealed}
          onSidebarRevealEnd={() => setSidebarRevealed(false)}
          onSidebarPeekEnd={() => setSidebarPeek(false)}
          drawer={{
            open: drawerOpen,
            onOpenChange: (open) => setDrawerRoute(open ? routeKey : undefined),
          }}
          navigationRail={
            <NavigationRail
              items={[
                {
                  id: "spaces",
                  onPreview: () => {
                    if (drawerOpen) return
                    if (page !== undefined || !spacesDocked)
                      setSidebarPeek(true)
                  },
                  label: "Spaces",
                  icon: "spaces",
                  selected: spacesDocked && page === undefined,
                  expanded: sidebarHidden
                    ? spacesFloating
                    : spacesDocked && page === undefined,
                  shortcut: props.sidebarShortcut,
                  onPress: () => {
                    setSidebarPeek(false)
                    if (drawerOpen) {
                      if (page === undefined) return
                      setDrawerRoute(spacesRouteKey)
                      props.onOpenSpaces?.()
                    } else if (page !== undefined) props.onOpenSpaces?.()
                    else if (sidebarHidden) setSidebarRevealed(!sidebarRevealed)
                    else props.onToggleSpaces?.()
                  },
                },
                {
                  id: "search",
                  label: "Search",
                  icon: "search",
                  shortcut: props.commandPaletteShortcutKeys,
                  onPress: () => {
                    setSidebarPeek(false)
                    closeDrawer()
                    props.commandPalette?.open()
                  },
                },
                ...(folders === undefined
                  ? []
                  : [
                      {
                        id: "folders",
                        label: "Folders",
                        icon: "folder" as const,
                        selected: page === "Folders",
                        onPress: () => {
                          setSidebarPeek(false)
                          closeDrawer()
                          props.folders?.onOpen()
                        },
                      },
                    ]),
                {
                  id: "plugins",
                  label: "Plugins",
                  icon: "store",
                  selected: page === "Plugins",
                  onPress: () => {
                    closeDrawer()
                    props.commandPalette?.selectItem("action:settings:plugins")
                  },
                },
                {
                  id: "computers",
                  label: "Computers",
                  icon: "laptop",
                  selected: page === "Computers",
                  onPress: () => {
                    closeDrawer()
                    props.commandPalette?.selectItem(
                      "action:settings:computers",
                    )
                  },
                },
              ]}
              action={outerUpdates.action}
              footer={[
                {
                  id: "settings",
                  label: "Settings",
                  icon: "settings",
                  selected: page === "Settings",
                  shortcut: props.settingsShortcut,
                  onPress:
                    props.onOpenSettings === undefined
                      ? undefined
                      : closingDrawer(props.onOpenSettings),
                },
              ]}
            />
          }
          pageSidebar={
            computers !== undefined ? (
              <OuterComputersSidebar
                selectedId={computers.selectedId}
                onSelectConfigure={closingDrawer(computers.onSelectConfigure)}
                onSelectComputer={closingDrawer(computers.onSelectComputer)}
                titlebarInset={desktop}
                width={pageSidebarWidth}
              />
            ) : plugins !== undefined ? (
              <OuterPluginsSidebar
                selectedId={plugins.selectedId}
                onSelectMarketplace={closingDrawer(plugins.onSelectMarketplace)}
                onSelectInstalled={closingDrawer(plugins.onSelectInstalled)}
                titlebarInset={desktop}
                width={pageSidebarWidth}
              />
            ) : settings !== undefined ? (
              <SectionSidebar
                title="Settings"
                groups={[
                  {
                    id: "sections",
                    items: settingsNavigation.map((section, index) => ({
                      id: section.id,
                      label: section.label,
                      leading: (
                        <SettingsIconTile icon={section.icon} index={index} />
                      ),
                      keywords: section.description,
                      results: (
                        Object.entries(APP_SETTINGS_SEARCH_INDEX).find(
                          ([id]) => id === section.id,
                        )?.[1] ?? []
                      ).map((field) => ({ id: field.id, label: field.title })),
                    })),
                  },
                ]}
                selectedId={settings.section}
                onSelect={closingDrawer(settings.onSelectSection)}
                onSelectResult={closingDrawer(settings.onSelectField)}
                search={{
                  label: "Search settings",
                  value: settingsFilter,
                  onValueChange: setSettingsFilter,
                }}
                titlebarInset={desktop}
                width={pageSidebarWidth}
              />
            ) : folders?.open ? (
              <OuterAccountFoldersSidebar
                selectedKind={folders.kind}
                onSelectKind={closingDrawer(folders.onSelectKind)}
                titlebarInset={desktop}
                width={pageSidebarWidth}
              />
            ) : undefined
          }
          commandPalette={
            props.commandPalette === undefined
              ? undefined
              : {
                  items: props.commandPalette.items,
                  open: props.commandPalette.state.open,
                  query: props.commandPalette.state.query,
                  category: props.commandPalette.state.category,
                  selectedItemId: props.commandPalette.state.selectedItemId,
                  onOpenChange: (open) => {
                    if (!open) props.commandPalette?.close()
                  },
                  onQueryChange: props.commandPalette.setQuery,
                  onCategoryChange: props.commandPalette.setCategory,
                  onSelectedItemChange: props.commandPalette.setHighlightedItem,
                }
          }
          showSpaceShortcuts={spaceShortcutsHeld}
        >
          <ClientRouteCatalogShell
            backgroundSpace={props.selectedItemId}
            hidden={page !== undefined}
            home={
              props.onOpenDefaultSpace === undefined
                ? undefined
                : {
                    name: defaultSpaceName || "home",
                    onOpen: props.onOpenDefaultSpace,
                  }
            }
          />
          {page !== undefined && page !== "Folders" ? (
            <OuterClientRoutePresentationOverlayOutlet
              label={`${page} content`}
            />
          ) : props.spaceSettingsOpen ? (
            <OuterClientRoutePresentationOverlayOutlet label="Space settings" />
          ) : null}
          {folders?.content}
          {preloadedSpaces.length === 0 ? null : (
            <SpacePreloads
              spaces={preloadedSpaces}
              selected={props.selectedItemId}
            />
          )}
        </AppFrame>
        {props.creationDialog}
        {outerUpdates.dialog}
      </WindowBackground>
    </SettingsShell>
  )
}

function OuterClientConnectionNoticeOutlet(props: {
  readonly notice: OuterClientConnectionNotice
}) {
  const reconnecting = useProjection(
    props.notice.projection,
    (snapshot) => snapshot.value.reconnecting,
  )
  return reconnecting ? (
    <ConnectionNotice
      title="Lost connection to the Gateway"
      detail="Reconnecting…"
      onRetry={props.notice.retry}
      testId="outer-client-connection-notice"
    />
  ) : null
}

const bootstrapLoadingLabel = (
  phase: Exclude<OuterClientGateState["phase"], "ready" | "failed">,
): string =>
  ({
    "server-readiness": "Connecting to Gateway",
    "runtime-readiness": "Starting runtime",
    "authentication-check": "Checking authentication",
    "authentication-required": "Checking authentication",
    "partition-replacing": "Switching workspace",
  })[phase]

export function OuterClientBootstrapRoot(props: {
  readonly gate: Projection<typeof OuterClientGateStateSchema>
  readonly appearance: OuterClientApplicationAppearanceBinding
  readonly rootSurfaceResidence: ReactDomSurfaceResidence
  readonly connectionNotice?: OuterClientConnectionNotice
}) {
  const state = useProjection(props.gate, (snapshot) => snapshot.value)
  const appearanceSnapshot = useProjection(
    props.appearance.projection,
    (snapshot) => snapshot,
  )
  const prepared = props.appearance.resolvePrepared(appearanceSnapshot)
  if (state.phase === "ready") {
    if (prepared === undefined) {
      return appearanceSnapshot.value._tag === "non-ready" ? null : (
        <AppLoadingScreen
          label="Preparing appearance"
          testId="outer-client-appearance-root"
        />
      )
    }
    return (
      <OuterClientApplicationAppearanceProviders prepared={prepared}>
        <ReactDomSurfaceResidenceHost
          residence={props.rootSurfaceResidence}
          definitionId={OuterClientRootSurfaceId}
          testId="outer-client-root-surface-host"
        />
        {props.connectionNotice === undefined ? null : (
          <OuterClientConnectionNoticeOutlet notice={props.connectionNotice} />
        )}
      </OuterClientApplicationAppearanceProviders>
    )
  }
  if (state.phase === "failed") return null
  const content = (
    <AppLoadingScreen
      label={bootstrapLoadingLabel(state.phase)}
      testId="outer-client-bootstrap-root"
    />
  )
  return prepared === undefined ? (
    content
  ) : (
    <OuterClientApplicationAppearanceProviders prepared={prepared}>
      {content}
    </OuterClientApplicationAppearanceProviders>
  )
}
