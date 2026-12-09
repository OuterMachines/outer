import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  field: { display: "flex", flexDirection: "column", gap: 8 },
  dropZone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    width: "100%",
    aspectRatio: "1",
    boxSizing: "border-box",
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 18%, transparent)`,
      ":hover:not(:disabled)": `color-mix(in srgb, ${t.foregroundBase} 28%, transparent)`,
    },
    font: "inherit",
    textAlign: "center",
    color: t.foregroundBase,
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 3%, transparent)`,
      ":hover:not(:disabled)": `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
      ":focus-visible": `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
    },
    outline: "none",
    cursor: { default: "pointer", ":disabled": "default" },
    opacity: { default: 1, ":disabled": 0.6 },
  },
  dragging: {
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    borderColor: t.foregroundMuted,
  },
  preview: { pointerEvents: "none" },
  copy: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    pointerEvents: "none",
  },
  error: { color: t.criticalSolid, fontSize: 12 },
  actions: { paddingTop: 8 },
})
