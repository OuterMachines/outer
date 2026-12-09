import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  list: { display: "flex", flexDirection: "column" },
  item: { borderRadius: 8 },
  divided: {
    borderRadius: 0,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: { default: t.borderBase, ":last-child": "transparent" },
  },
  movable: { cursor: { default: "grab", ":active": "grabbing" } },
  moving: { opacity: 0.4 },
  dropBefore: { boxShadow: `inset 0 2px 0 ${t.accentBase}` },
  dropAfter: { boxShadow: `inset 0 -2px 0 ${t.accentBase}` },
})
