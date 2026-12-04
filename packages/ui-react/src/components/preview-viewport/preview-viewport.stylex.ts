import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  viewport: {
    display: "flex",
    position: "relative",
    isolation: "isolate",
    width: "100%",
    height: 804,
    minHeight: 0,
    overflow: "hidden",
    border: "1px solid",
    borderColor: t.borderStrong,
    borderRadius: 12,
    backgroundColor: t.surfaceCanvas,
  },
  phone: { width: 390, height: 844, maxWidth: "100%", borderRadius: 32 },
  backdrop: {
    position: "absolute",
    width: "100%",
    height: "100%",
    inset: 0,
    objectFit: "cover",
    zIndex: -1,
  },
})
