import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  sidebar: {
    display: "flex",
    flexDirection: "column",
    width: 240,
    maxHeight: "var(--outer-stacked-page-sidebar-max-height, none)",
    flexShrink: 0,
    minHeight: 0,
    boxSizing: "border-box",
    backgroundColor: `var(--outer-workspace-sidebar-background, ${t.workspaceCanvasContent})`,
  },
  titlebarInset: {
    paddingTop: 0,
  },
  withoutHeader: { paddingTop: 12 },
  sidebarHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    height: 40,
    flexShrink: 0,
    paddingInline: 8,
    boxSizing: "border-box",
  },
  // Reserved for the frame's sidebar toggle, which floats above the header
  // at this exact spot so it can stay put while the sidebar slides.
  headerToggleSlot: { width: 30, height: 30, flexShrink: 0 },
  titlebarHeader: {
    height: "var(--outer-sidebar-titlebar-header-height, 56px)",
    boxSizing: "border-box",
    paddingTop: 16,
    paddingBottom: 8,
    paddingLeft: "var(--outer-sidebar-titlebar-inset, 92px)",
  },
  titleHeader: {
    height: "auto",
    minHeight: 44,
    justifyContent: "flex-start",
    paddingTop: 12,
    paddingBottom: 8,
    paddingLeft:
      "calc(var(--outer-sidebar-inline-inset, 8px) + var(--outer-navigation-row-inline-inset, 8px) + 2px)",
    paddingRight:
      "calc(var(--outer-sidebar-inline-inset, 8px) + var(--outer-navigation-row-inline-inset, 8px) + 2px)",
  },
  nativeTitleHeader: { minHeight: 64, paddingTop: 32 },
  navigation: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    flex: 1,
    overflowY: "auto",
    minHeight: 0,
    paddingInline: "var(--outer-sidebar-inline-inset, 8px)",
    paddingTop: 4,
    paddingBottom: 8,
    boxSizing: "border-box",
  },
  topSearch: {
    paddingInline: 8,
    paddingBottom: 8,
    flexShrink: 0,
    WebkitAppRegion: "no-drag",
  },
  sidebarSearch: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
  },
  sidebarFooter: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    width: "100%",
    flexShrink: 0,
    padding: 8,
    boxSizing: "border-box",
  },
})
