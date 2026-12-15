import { styles as s0 } from "#components/workspace-layout/workspace-layout.stylex"
import * as stylex from "@stylexjs/stylex"
import { type PointerEvent, type ReactNode } from "react"
import { CollapseTransition } from "#components/collapse-transition/collapse-transition"
import { Icon } from "#components/icon/icon"
import { copySelectionWithoutTheme } from "#internal/clean-copy"
import { styles as s1 } from "#internal/presentation/primitives.stylex"

/**
 * Set on the content element (module-private; Surfaces read the variable by
 * name in their styles): how far a Surface's header row must start from
 * the content's leading edge. Zero while the sidebar is open; the width of the
 * native traffic lights on desktop while it is collapsed.
 */
const WORKSPACE_CONTENT_INSET_START_PROPERTY =
  "--outer-workspace-content-inset-start"

const TRAFFIC_LIGHT_INSET_PX = 92

const WORKSPACE_DRAWER_OPEN_EVENT = "outer-workspace-drawer-open"

export const openWorkspaceDrawer = (from: Element) =>
  from.dispatchEvent(
    new CustomEvent(WORKSPACE_DRAWER_OPEN_EVENT, { bubbles: true }),
  )

export type WorkspaceDrawer = {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

const contentInsetStart = (
  collapsed: boolean,
  titlebarInset: boolean,
  compact: boolean,
  navigationRail: boolean,
): string => {
  if (!collapsed || compact || !titlebarInset) return "0px"
  return navigationRail
    ? "var(--outer-sidebar-titlebar-inset)"
    : `${TRAFFIC_LIGHT_INSET_PX}px`
}

export function WorkspaceLayout({
  sidebar,
  pageSidebar,
  navigationRail,
  navigationRailExpanded = false,
  hideSidebar = false,
  spaceNavigation,
  children,
  inspector,
  compact = false,
  surface = "material",
  titlebarInset = false,
  sidebarResizeHandle,
  sidebarOverlay = false,
  onSidebarPeekEnd,
  sidebarRevealed = false,
  onSidebarRevealEnd,
  drawer,
}: {
  readonly sidebar?: ReactNode
  readonly pageSidebar?: ReactNode
  readonly navigationRail?: ReactNode
  readonly navigationRailExpanded?: boolean
  readonly hideSidebar?: boolean
  readonly spaceNavigation?: {
    readonly label: string
    readonly expanded: boolean
    readonly onPress: () => void
  }
  readonly children: ReactNode
  readonly inspector?: ReactNode
  readonly compact?: boolean
  readonly surface?: "canvas" | "material"
  readonly titlebarInset?: boolean
  readonly sidebarResizeHandle?: ReactNode
  readonly sidebarOverlay?: boolean
  readonly onSidebarPeekEnd?: () => void
  readonly sidebarRevealed?: boolean
  readonly onSidebarRevealEnd?: () => void
  readonly drawer?: WorkspaceDrawer
}) {
  const listenForDrawer = (frame: HTMLDivElement | null) => {
    if (frame === null || drawer === undefined) return undefined
    const open = () => {
      drawer.onOpenChange(true)
      requestAnimationFrame(() =>
        frame
          .querySelector<HTMLElement>("[data-outer-sidebar-area] button")
          ?.focus({ preventScroll: true }),
      )
    }
    const close = (event: KeyboardEvent) => {
      if (drawer.open && event.key === "Escape") drawer.onOpenChange(false)
    }
    frame.addEventListener(WORKSPACE_DRAWER_OPEN_EVENT, open)
    frame.addEventListener("keydown", close)
    return () => {
      frame.removeEventListener(WORKSPACE_DRAWER_OPEN_EVENT, open)
      frame.removeEventListener("keydown", close)
    }
  }
  const dismissSidebarPeekOutside = (event: PointerEvent<HTMLDivElement>) => {
    if (!sidebarOverlay) return
    const regions = event.currentTarget.querySelectorAll(
      "[data-outer-navigation-rail], [data-outer-sidebar-peek]",
    )
    for (const region of regions) {
      const bounds = region.getBoundingClientRect()
      if (
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom
      )
        return
    }
    if (
      event.currentTarget
        .querySelector("[data-outer-sidebar-peek]")
        ?.contains(document.activeElement)
    )
      return
    onSidebarPeekEnd?.()
  }
  const sidebarPreview = (
    <div
      {...stylex.props(
        s0.sidebarPeek,
        navigationRail !== undefined && s0.railSidebarPeek,
      )}
      data-outer-sidebar-peek="true"
    >
      <CollapseTransition
        motion="fade"
        xstyle={[
          s1.floatingCard,
          s0.sidebarPeekSurface,
          titlebarInset && s0.nativeSidebarPeekSurface,
        ]}
      >
        {sidebarOverlay ? sidebar : undefined}
      </CollapseTransition>
    </div>
  )
  return (
    <div
      ref={listenForDrawer}
      data-outer-workspace-frame="true"
      data-outer-workspace-drawer={drawer === undefined ? undefined : "true"}
      {...stylex.props(
        s0.frame,
        navigationRail !== undefined &&
          !navigationRailExpanded &&
          s0.withNavigationRail,
        titlebarInset && s0.nativeTitlebar,
        surface === "material" && s0.materialFrame,
        surface === "material" && titlebarInset && s0.nativeMaterialFrame,
        surface === "canvas" && s0.canvasFrame,
        compact && s0.mobileFrame,
      )}
      onCopy={copySelectionWithoutTheme}
      onPointerMove={sidebarOverlay ? dismissSidebarPeekOutside : undefined}
      onPointerLeave={sidebarOverlay ? dismissSidebarPeekOutside : undefined}
      onKeyDown={(event) => {
        if (sidebarOverlay && event.key === "Escape") onSidebarPeekEnd?.()
        if (sidebarRevealed && event.key === "Escape") onSidebarRevealEnd?.()
      }}
      onBlur={(event) => {
        if (
          sidebarOverlay &&
          event.relatedTarget instanceof Element &&
          !event.relatedTarget.closest(
            "[data-outer-sidebar-peek], [data-outer-sidebar-preview-trigger]",
          )
        )
          onSidebarPeekEnd?.()
      }}
    >
      {surface === "material" && titlebarInset ? (
        <div
          {...stylex.props(s0.nativeMaterialLayer)}
          aria-hidden="true"
          data-outer-native-material-layer="workspace"
        />
      ) : null}
      {titlebarInset ? (
        <div
          {...stylex.props(s0.titlebarDragLayer)}
          data-outer-window-drag-layer="native-titlebar"
        />
      ) : null}
      {hideSidebar && !compact ? (
        <span data-outer-sidebar-reveal="true" aria-hidden="true" />
      ) : null}
      <div
        {...stylex.props(
          s0.sidebarArea,
          compact && s0.compactSidebarArea,
          drawer !== undefined && s1.floatingCardNarrow,
          drawer !== undefined && s0.drawerArea,
          drawer?.open === true && s0.drawerAreaOpen,
        )}
        data-outer-sidebar-area="true"
        data-outer-sidebar-drawer={
          drawer === undefined ? undefined : drawer.open ? "open" : "closed"
        }
        data-outer-sidebar-auto-hide={
          hideSidebar && !compact ? "true" : undefined
        }
        data-outer-sidebar-revealed={
          hideSidebar && !compact && sidebarRevealed ? "true" : undefined
        }
        onPointerLeave={
          hideSidebar && sidebarRevealed ? onSidebarRevealEnd : undefined
        }
      >
        {navigationRail === undefined ? null : (
          <div
            {...stylex.props(
              s0.navigationRail,
              navigationRailExpanded && s0.expandedRail,
            )}
            data-outer-navigation-rail="true"
          >
            {navigationRail}
            {sidebarPreview}
          </div>
        )}
        {navigationRail === undefined ? sidebarPreview : null}
        {pageSidebar !== undefined ? (
          <div
            {...stylex.props(s0.pageSidebarSlot)}
            data-outer-page-sidebar="true"
          >
            {pageSidebar}
          </div>
        ) : sidebarOverlay ? null : compact ? (
          sidebar
        ) : (
          <CollapseTransition>{sidebar}</CollapseTransition>
        )}
        {hideSidebar ? (
          <div {...stylex.props(s0.sidebarResizeEnd)}>
            {sidebarResizeHandle}
          </div>
        ) : null}
      </div>
      {drawer === undefined ? null : (
        <div
          {...stylex.props(s0.drawerScrim, drawer.open && s0.drawerScrimOpen)}
          aria-hidden="true"
          data-outer-sidebar-drawer-scrim="true"
          onClick={() => drawer.onOpenChange(false)}
        />
      )}
      <div
        {...stylex.props(
          s0.inset,
          compact && s0.mobileInset,
          drawer !== undefined &&
            pageSidebar !== undefined &&
            s0.drawerPageInset,
        )}
        data-outer-workspace-inset="true"
      >
        {hideSidebar ? null : drawer === undefined ? (
          sidebarResizeHandle
        ) : (
          <div {...stylex.props(s0.drawerOnlyWide)}>{sidebarResizeHandle}</div>
        )}
        {drawer === undefined || pageSidebar === undefined ? null : (
          <div {...stylex.props(s0.drawerBar)}>
            <WorkspaceDrawerButton />
          </div>
        )}
        <div
          {...stylex.props(
            s0.content,
            navigationRail !== undefined && s0.railContent,
            navigationRail !== undefined &&
              drawer !== undefined &&
              s0.drawerContent,
            surface === "material" && s0.materialContent,
            surface === "material" && titlebarInset && s0.nativeMaterialContent,
            surface === "canvas" && s0.canvasContent,
            compact && s0.mobileContent,
          )}
          data-outer-find-page=""
          ref={(element) => {
            element?.style.setProperty(
              WORKSPACE_CONTENT_INSET_START_PROPERTY,
              contentInsetStart(
                hideSidebar ||
                  (!navigationRailExpanded &&
                    pageSidebar === undefined &&
                    (sidebar === undefined || sidebarOverlay)),
                titlebarInset,
                compact,
                navigationRail !== undefined && !hideSidebar,
              ),
            )
          }}
        >
          {children}
          {inspector}
          {spaceNavigation === undefined ? null : (
            <button
              {...stylex.props(
                s1.button,
                s1.glass,
                s1.glassPressable,
                s0.spaceNavigation,
              )}
              type="button"
              aria-label={`${spaceNavigation.label}, toggle Spaces sidebar`}
              aria-expanded={spaceNavigation.expanded}
              onClick={spaceNavigation.onPress}
            >
              <Icon name="spaces" size={16} tone="subtle" />
              <span {...stylex.props(s1.truncate)}>
                {spaceNavigation.label}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function WorkspaceDrawerButton() {
  return (
    <button
      {...stylex.props(s0.drawerButton)}
      type="button"
      aria-label="Open sidebar"
      onClick={(event) => openWorkspaceDrawer(event.currentTarget)}
    >
      <Icon name="sidebar" size={20} tone="inherit" />
    </button>
  )
}
