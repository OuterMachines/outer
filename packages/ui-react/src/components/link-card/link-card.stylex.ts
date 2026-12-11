import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    width: "100%",
    maxWidth: 360,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    boxSizing: "border-box",
    borderStyle: "solid",
    borderWidth: 1,
    borderColor: t.borderBase,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: t.surfaceRaised,
    color: t.foregroundBase,
  },
  menuTrigger: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  cardOpenable: {
    cursor: "pointer",
    borderColor: {
      default: t.borderBase,
      ":hover": t.borderStrong,
    },
  },
  cardOpening: {
    cursor: "progress",
  },
  picture: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "100%",
    aspectRatio: "1.91 / 1",
    backgroundColor: t.surfaceSunken,
    color: t.foregroundSubtle,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    borderBottomColor: t.borderBase,
  },
  pictureClosed: {
    opacity: 0.55,
  },
  image: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  globe: {
    width: 44,
    height: 44,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 12,
  },
  text: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    flexGrow: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: 1.3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  address: {
    fontSize: 12,
    lineHeight: 1.3,
    color: t.foregroundMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  note: {
    fontSize: 12,
    lineHeight: 1.3,
    color: t.foregroundSubtle,
  },
  action: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
})
