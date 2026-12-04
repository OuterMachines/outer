import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const NARROW = "@media (max-width: 720px)"

export const styles = stylex.create({
  page: {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 14,
    boxSizing: "border-box",
    paddingTop: "calc(var(--outer-navigation-rail-top-inset, 8px) + 16px)",
    paddingBottom: 28,
    paddingInline: { default: 48, [NARROW]: 16 },
    overflowY: "auto",
    overflowX: "hidden",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    "::-webkit-scrollbar": { width: 5 },
    "::-webkit-scrollbar-track": { backgroundColor: "transparent" },
    "::-webkit-scrollbar-thumb": {
      backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 22%, transparent)`,
      borderRadius: 999,
    },
  },
  spacious: { gap: 24 },
  back: { width: "100%", maxWidth: 760 },
  heading: { display: "flex", flexDirection: "column", gap: 2 },
  spaciousHeading: { gap: 4 },
  spaciousHeader: { gap: 24 },
  spaciousDescription: { fontSize: 13, lineHeight: "20px" },
  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    flexWrap: { default: "nowrap", [NARROW]: "wrap" },
    gap: 14,
    width: "100%",
    maxWidth: 760,
    flexShrink: 0,
  },
  title: {
    margin: 0,
    fontSize: 20,
    lineHeight: "26px",
    fontWeight: 600,
    letterSpacing: "-0.015em",
    color: t.foregroundBase,
  },
  description: {
    margin: 0,
    fontSize: 12,
    lineHeight: "18px",
    color: t.foregroundSubtle,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 22,
    width: "100%",
    maxWidth: 760,
    flexShrink: 0,
  },
})
