import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  avatar: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`,
    color: t.foregroundMuted,
    fontSize: 11,
    fontWeight: t.fontUiStrongWeight,
    objectFit: "cover",
    width: 24,
    height: 24,
    borderRadius: 7,
  },
  avatarImage: {
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 8%, ${t.surfaceRaisedFallback})`,
  },
  avatarClear: { backgroundColor: "transparent" },
  avatarColor: (background: string, foreground: string) => ({
    backgroundColor: background,
    color: foreground,
  }),
  avatarChip: { width: 14, height: 14, borderRadius: 4, fontSize: 9 },
  avatarSmall: { width: 18, height: 18, borderRadius: 5 },
  avatarMark: { width: 28, height: 28, borderRadius: "50%", fontSize: 12 },
  avatarMessage: { width: 32, height: 32, borderRadius: 8 },
  avatarAuthor: { width: 24, height: 24, borderRadius: "50%" },
  avatarLarge: { width: 44, height: 44, borderRadius: 12 },
  avatarIdentity: { width: 48, height: 48, borderRadius: 12, fontSize: 22 },
  avatarGroupLarge: {
    width: 30,
    height: 30,
    borderRadius: "50%",
    fontSize: 14,
  },
  avatarGroupSmall: {
    width: 22,
    height: 22,
    borderRadius: "50%",
    fontSize: 10,
  },
  avatarPinned: { width: 72, height: 72, borderRadius: "50%", fontSize: 28 },
  avatarProfile: { width: 100, height: 100, borderRadius: "50%", fontSize: 36 },
  avatarProfileCompact: {
    width: 72,
    height: 72,
    borderRadius: "50%",
    fontSize: 26,
  },
})
