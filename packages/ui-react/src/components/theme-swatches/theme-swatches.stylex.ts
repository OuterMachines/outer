import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  row: { display: "inline-flex", alignItems: "center", gap: 4 },
  swatch: {
    width: 14,
    height: 14,
    boxSizing: "border-box",
    borderRadius: 4,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
    flexShrink: 0,
  },
  accent: { backgroundColor: t.accentBase },
  canvas: { backgroundColor: t.surfaceCanvas },
  raised: { backgroundColor: t.surfaceRaised },
  foreground: { backgroundColor: t.foregroundBase },
})
