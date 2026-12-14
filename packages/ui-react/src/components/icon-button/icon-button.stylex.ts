import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  native: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 11%, transparent)`,
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 9%, transparent)`,
      ":active": `color-mix(in srgb, ${t.foregroundBase} 13%, transparent)`,
    },
    boxShadow: `inset 0 1px 0 color-mix(in srgb, ${t.foregroundBase} 6%, transparent), 0 1px 2px rgb(0 0 0 / 24%)`,
    color: t.foregroundMuted,
  },
  nativeCompact: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderColor: "transparent",
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 7%, transparent)`,
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 11%, transparent)`,
      ":active": `color-mix(in srgb, ${t.foregroundBase} 15%, transparent)`,
    },
    boxShadow: "none",
    color: { default: t.foregroundMuted, ":hover": t.foregroundBase },
  },
  nativePressed: {
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 30%, transparent)`,
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 22%, transparent)`,
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 27%, transparent)`,
    },
    color: { default: t.foregroundBase, ":hover": t.foregroundBase },
  },
  tooltipContent: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  iconButton: {
    width: 32,
    height: 32,
    padding: 0,
    borderRadius: 8,
    color: { default: t.foregroundSubtle, ":hover": t.foregroundBase },
  },
  smallButton: { width: 24, height: 24, borderRadius: 6 },
  touchButton: { width: 44, height: 44, borderRadius: 999 },
  round: { borderRadius: 999 },
  materialGlyph: {
    color: { default: t.foregroundMuted, ":hover": t.foregroundBase },
  },
  scrim: {
    borderColor: "transparent",
    // Hover lifts the scrim toward white so it reads over a dark picture too.
    backgroundColor: {
      default: "rgb(0 0 0 / 55%)",
      ":hover": "rgb(255 255 255 / 15%)",
      ":active": "rgb(255 255 255 / 28%)",
    },
    color: "#ffffff",
  },
})
