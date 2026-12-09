import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  propertyList: {
    display: "grid",
    gridTemplateColumns: {
      default: "max-content minmax(0, 1fr)",
      "@media (max-width: 480px)": "minmax(0, 1fr)",
    },
    columnGap: 12,
    rowGap: { default: 8, "@media (max-width: 480px)": 2 },
    margin: 0,
    fontSize: 12,
    lineHeight: "18px",
  },
  propertyTerm: {
    color: t.foregroundSubtle,
    whiteSpace: "nowrap",
    marginTop: { default: 0, "@media (max-width: 480px)": 6 },
  },
  propertyValue: {
    color: t.foregroundMuted,
    margin: 0,
    overflowWrap: "anywhere",
  },
  propertyValueMono: {
    fontFamily: t.fontCodeFamily,
    fontWeight: t.fontCodeRegularWeight,
  },
})
