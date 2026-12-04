import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  mark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    borderRadius: 7,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 7%, transparent)`,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    lineHeight: "14px",
    fontWeight: 600,
    userSelect: "none",
  },
  sized: (size: number) => ({ width: size, height: size }),
  image: {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    borderRadius: "inherit",
  },
  // Two-letter monograms sit smaller so they stay inside the chip.
  compact: { fontSize: 8 },
  tiny: { borderRadius: 4, fontSize: 8, lineHeight: "10px" },
  small: { borderRadius: 5, fontSize: 11, lineHeight: "12px" },
  smallCompact: { fontSize: 9 },
  large: { borderRadius: 8, fontSize: 14, lineHeight: "16px", fontWeight: 500 },
  largeCompact: { fontSize: 13 },
  catalog: {
    borderRadius: 10,
    fontSize: 18,
    lineHeight: "22px",
    fontWeight: 500,
  },
  catalogCompact: { fontSize: 13 },
  hero: {
    borderRadius: 15,
    fontSize: 24,
    lineHeight: "28px",
    fontWeight: 500,
  },
  heroCompact: { fontSize: 20 },
  // A plugin's own color tints the chip and lifts the monogram toward the
  // foreground so it stays legible over the tint.
  tinted: (color: string) => ({
    backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
    color: `color-mix(in srgb, ${color} 65%, ${t.foregroundBase})`,
  }),
})
