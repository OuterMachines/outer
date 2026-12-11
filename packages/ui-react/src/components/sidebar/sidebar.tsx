import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as s0 } from "#components/sidebar/sidebar.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

const STACKED_PAGE_SIDEBAR_WIDTH_PROPERTY = "--outer-stacked-page-sidebar-width"

export function Sidebar({
  label,
  header,
  headerPresentation = "controls",
  search,
  searchPosition = "bottom",
  children,
  footer,
  titlebarInset = false,
  width,
}: {
  readonly label: string
  readonly headerPresentation?: "controls" | "title"
  readonly header: ReactNode
  readonly search?: ReactNode
  readonly searchPosition?: "top" | "bottom"
  readonly children: ReactNode
  readonly footer?: ReactNode
  readonly titlebarInset?: boolean
  readonly width?: number
}) {
  const [navigationRef, edges] = useScrollEdges<HTMLElement>()
  const showHeader = header !== null || titlebarInset
  return (
    <aside
      {...stylex.props(
        s0.sidebar,
        titlebarInset && s0.titlebarInset,
        !showHeader && s0.withoutHeader,
      )}
      style={
        width === undefined
          ? undefined
          : {
              width: `var(${STACKED_PAGE_SIDEBAR_WIDTH_PROPERTY}, ${width}px)`,
            }
      }
      aria-label={label}
      data-outer-sidebar-titlebar-inset={titlebarInset ? "true" : undefined}
    >
      {showHeader ? (
        <div
          {...stylex.props(
            s0.sidebarHeader,
            titlebarInset && s0.titlebarHeader,
            headerPresentation === "title" && s0.titleHeader,
            headerPresentation === "title" &&
              titlebarInset &&
              s0.nativeTitleHeader,
          )}
          data-outer-sidebar-titlebar-controls={
            titlebarInset ? "aligned" : undefined
          }
        >
          {headerPresentation === "controls" ? (
            <span {...stylex.props(s0.headerToggleSlot)} aria-hidden="true" />
          ) : null}
          {header}
        </div>
      ) : null}
      {searchPosition === "top" && search !== undefined ? (
        <div {...stylex.props(s0.topSearch)}>{search}</div>
      ) : null}
      <nav
        ref={navigationRef}
        {...stylex.props(s0.navigation, scrollEdgeFade(edges))}
        aria-label={label}
        data-outer-sidebar-navigation="true"
      >
        {children}
      </nav>
      {(searchPosition === "bottom" && search !== undefined) ||
      footer !== undefined ? (
        <div
          {...stylex.props(s0.sidebarFooter)}
          data-outer-sidebar-footer="true"
        >
          <div
            {...stylex.props(s0.sidebarSearch)}
            data-outer-sidebar-search="true"
          >
            {searchPosition === "bottom" ? search : null}
          </div>
          {footer}
        </div>
      ) : null}
    </aside>
  )
}
