import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  padCompact: { padding: 8 },
  padNormal: { padding: 16 },
  padRoomy: { padding: 24 },
  outlined: {
    border: "0.5px solid",
    borderColor: t.borderBase,
    borderRadius: 12,
  },
  canvas: { backgroundColor: t.surfaceCanvas },
  raised: {
    backgroundColor: t.surfaceRaised,
    backdropFilter: t.surfaceRaisedBackdropFilter,
  },
  sunken: {
    backgroundColor: t.surfaceSunken,
    backdropFilter: t.surfaceSunkenBackdropFilter,
  },
})
