import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const glassRims =
  "inset 0 1px 0 light-dark(rgb(255 255 255 / 70%), rgb(255 255 255 / 22%)), inset 0 -1px 0 light-dark(rgb(0 0 0 / 5%), rgb(255 255 255 / 6%)), inset 0 0 14px light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 4%))"
const glassSheen =
  "linear-gradient(to bottom, light-dark(rgb(255 255 255 / 30%), rgb(255 255 255 / 7%)), light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 0%)) 55%, light-dark(rgb(0 0 0 / 4%), rgb(255 255 255 / 0%)))"
const glassSheenLit =
  "linear-gradient(to bottom, light-dark(rgb(0 0 0 / 3%), rgb(255 255 255 / 11%)), light-dark(rgb(0 0 0 / 3%), rgb(255 255 255 / 2%)) 70%, light-dark(rgb(0 0 0 / 5%), rgb(255 255 255 / 2%)))"
const glassSheenPressed =
  "linear-gradient(to bottom, light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 4%)), light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 0%)) 55%, light-dark(rgb(0 0 0 / 8%), rgb(255 255 255 / 0%)))"
const glassThumbSheen =
  "linear-gradient(to bottom, light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 11%)), light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 2%)) 70%, light-dark(rgb(0 0 0 / 3%), rgb(255 255 255 / 2%)))"
const glassTint = `color-mix(in srgb, ${t.surfaceRaisedFallback} 50%, transparent)`
const glassHairline = "light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 12%))"
const glassHairlineHover =
  "light-dark(rgb(0 0 0 / 14%), rgb(255 255 255 / 16%))"
const glassHairlineActive =
  "light-dark(rgb(0 0 0 / 20%), rgb(255 255 255 / 22%))"
const glassChipHairline =
  "inset 0 0 0 1px light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 9%))"
const glassTrackFill = `light-dark(rgb(0 0 0 / 6%), color-mix(in srgb, ${t.surfaceRaisedFallback} 50%, transparent))`
const glassTrackSheen =
  "linear-gradient(to bottom, light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 7%)), light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 0%)) 55%)"
const glassTrackShadow =
  "inset 0 0 0 1px light-dark(rgb(0 0 0 / 0%), rgb(255 255 255 / 9%)), inset 0 1px 0 light-dark(rgb(0 0 0 / 0%), rgb(255 255 255 / 22%)), inset 0 -1px 0 light-dark(rgb(0 0 0 / 0%), rgb(255 255 255 / 6%)), inset 0 0 14px light-dark(rgb(0 0 0 / 0%), rgb(255 255 255 / 4%))"
const glassChipLift = "0 1px 1.5px light-dark(rgb(0 0 0 / 5%), rgb(0 0 0 / 0%))"
const glassDrop =
  "0 1px 2px light-dark(rgb(0 0 0 / 6%), rgb(0 0 0 / 16%)), 0 4px 12px -4px light-dark(rgb(0 0 0 / 10%), rgb(0 0 0 / 32%))"
const glassFloatingDrop =
  "0 2px 6px light-dark(rgb(0 0 0 / 6%), rgb(0 0 0 / 18%)), 0 12px 32px -10px light-dark(rgb(0 0 0 / 14%), rgb(0 0 0 / 45%))"
const glassThumbEdge =
  "inset 0 0 0 1px light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 14%))"
const glassThumbDrop =
  "0 1px 3px light-dark(rgb(0 0 0 / 14%), rgb(0 0 0 / 28%))"
const glassFieldFocusEdge =
  "inset 0 0 0 1px light-dark(rgb(0 0 0 / 22%), rgb(255 255 255 / 22%))"
const floatingCardHairline =
  "light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 10%))"
const floatingCardShadow =
  "inset 0 1px 0 light-dark(rgb(255 255 255 / 70%), rgb(255 255 255 / 12%)), inset 0 0 24px light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 3%)), 0 2px 6px light-dark(rgb(0 0 0 / 4%), rgb(0 0 0 / 0%)), 0 16px 48px -12px light-dark(rgb(0 0 0 / 16%), rgb(0 0 0 / 50%))"
const floatingCardFill = `color-mix(in srgb, light-dark(${t.surfaceSunkenFallback}, ${t.surfaceRaisedFallback}) 95%, ${t.foregroundBase})`
const NARROW = "@media (max-width: 720px)"

export const styles = stylex.create({
  base: { color: t.foregroundBase },
  muted: { color: t.foregroundMuted },
  subtle: { color: t.foregroundSubtle },
  accent: { color: t.accentOnSurface },
  positive: { color: t.positiveSolid },
  attention: { color: t.attentionSolid },
  critical: { color: t.criticalSolid },
  button: {
    appearance: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    flexShrink: 0,
    borderWidth: 0.5,
    borderStyle: "solid",
    borderColor: { default: t.borderBase, ":hover": t.borderStrong },
    borderRadius: 999,
    backgroundColor: {
      default: "transparent",
      ":hover": t.borderBase,
      ":active": t.borderStrong,
    },
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    lineHeight: "18px",
    fontWeight: t.fontUiRegularWeight,
    paddingInline: 12,
    height: 28,
    cursor: { default: "pointer", ":disabled": "default" },
    userSelect: "none",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
    whiteSpace: "nowrap",
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    outlineOffset: 2,
    opacity: { default: 1, ":disabled": 0.45 },
    WebkitAppRegion: "no-drag",
  },
  ghost: {
    borderColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 14%, transparent)`,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
      ":active": `color-mix(in srgb, ${t.foregroundBase} 9%, transparent)`,
    },
  },
  selected: {
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    color: t.foregroundBase,
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 16%, transparent)`,
    boxShadow: `inset 0 1px 0 color-mix(in srgb, ${t.foregroundBase} 4%, transparent)`,
  },
  glass: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: glassHairline,
      ":hover": glassHairlineHover,
      ":focus-within": glassHairlineActive,
    },
    backgroundColor: glassTint,
    backgroundImage: glassSheen,
    backdropFilter: "blur(20px) saturate(180%)",
    WebkitBackdropFilter: "blur(20px) saturate(180%)",
    boxShadow: `${glassRims}, ${glassDrop}`,
  },
  glassChip: {
    borderColor: "transparent",
    backgroundColor: glassTint,
    backgroundImage: glassSheen,
    boxShadow: `${glassChipHairline}, ${glassRims}, ${glassChipLift}`,
  },
  glassTrack: {
    borderColor: "transparent",
    backgroundColor: glassTrackFill,
    backgroundImage: glassTrackSheen,
    boxShadow: glassTrackShadow,
  },
  glassField: {
    borderColor: "transparent",
    backgroundColor: glassTint,
    backgroundImage: glassSheen,
    boxShadow: {
      default: `${glassChipHairline}, ${glassRims}, ${glassChipLift}`,
      ":focus-within": `${glassFieldFocusEdge}, ${glassRims}, ${glassChipLift}`,
    },
  },
  glassThumb: {
    borderColor: "transparent",
    backgroundColor: `light-dark(${t.surfaceRaisedFallback}, color-mix(in srgb, ${t.foregroundBase} 11%, transparent))`,
    backgroundImage: glassThumbSheen,
    boxShadow: `${glassThumbEdge}, ${glassRims}, ${glassThumbDrop}`,
  },
  glassFloating: {
    boxShadow: `${glassRims}, ${glassFloatingDrop}`,
  },
  glassPressable: {
    backgroundImage: {
      default: glassSheen,
      ":hover": glassSheenLit,
      ":active": glassSheenPressed,
    },
  },
  glassOpen: {
    borderColor: glassHairlineActive,
    backgroundImage: glassSheenLit,
  },
  glassTrigger: {
    "--outer-glass-hairline": {
      default: glassHairline,
      ":hover": glassHairlineHover,
      ":focus-visible": glassHairlineActive,
    },
    "--outer-glass-sheen": {
      default: glassSheen,
      ":hover": glassSheenLit,
      ":active": glassSheenPressed,
    },
  },
  glassWithinTrigger: {
    borderColor: "var(--outer-glass-hairline)",
    backgroundImage: "var(--outer-glass-sheen)",
    transitionProperty: "border-color",
    transitionDuration: "120ms",
  },
  floatingCard: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: floatingCardHairline,
    backgroundColor: floatingCardFill,
    boxShadow: floatingCardShadow,
  },
  floatingCardNarrow: {
    borderWidth: { default: null, [NARROW]: 1 },
    borderStyle: { default: null, [NARROW]: "solid" },
    borderColor: { default: null, [NARROW]: floatingCardHairline },
    backgroundColor: { default: null, [NARROW]: floatingCardFill },
    boxShadow: { default: null, [NARROW]: floatingCardShadow },
  },
  root: {
    boxSizing: "border-box",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    fontWeight: t.fontUiRegularWeight,
    fontSize: 14,
    lineHeight: "20px",
    minWidth: 0,
  },
  truncate: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  gapTight: { gap: 4 },
  grow: { flex: 1, minWidth: 0, minHeight: 0 },
  row: { display: "flex", alignItems: "center", gap: 8, minWidth: 0 },
  column: { display: "flex", flexDirection: "column", gap: 8, minWidth: 0 },
  inputFocus: {
    outline: { default: "none", ":focus-within": "2px solid" },
    outlineColor: { default: "transparent", ":focus-within": t.focusRing },
    outlineOffset: 2,
  },
  chevronOpen: { transform: "rotate(90deg)" },
})
