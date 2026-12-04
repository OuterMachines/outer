import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const sweep = stylex.keyframes({
  from: { backgroundPosition: "150% 0" },
  to: { backgroundPosition: "-50% 0" },
})

const appear = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
})

export const styles = stylex.create({
  skeleton: {
    animationName: {
      default: appear,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "240ms",
    animationDelay: "120ms",
    animationTimingFunction: "ease-out",
    animationFillMode: "backwards",
  },
  block: {
    display: "block",
    flexShrink: 0,
    backgroundColor: t.incomingBubble,
    backgroundImage: `linear-gradient(100deg, transparent 35%, color-mix(in srgb, ${t.foregroundBase} 6%, transparent) 50%, transparent 65%)`,
    backgroundSize: "200% 100%",
    backgroundRepeat: "no-repeat",
    backgroundAttachment: "fixed",
    animationName: {
      default: sweep,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.8s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  identity: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: "50%",
  },
  name: {
    width: 76,
    height: 26,
    borderRadius: 16,
  },
  transcript: {
    position: "absolute",
    inset: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    paddingTop: 120,
    paddingBottom: 94,
    paddingInline: 16,
    overflow: "hidden",
    scrollbarGutter: "stable",
    maskImage:
      "linear-gradient(transparent 0px, transparent 16px, black 60px, black calc(100% - 64px), rgb(0 0 0 / 35%) 100%)",
  },
  messages: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    width: "100%",
  },
  bubble: {
    maxWidth: "88%",
    borderRadius: 20,
  },
  outgoing: { alignSelf: "flex-end" },
  bubbleSize: (width: string, lines: number) => ({
    width,
    height: 16 + lines * 20,
  }),
  composerField: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    boxSizing: "border-box",
    height: 42,
    padding: 4,
    border: "1px solid",
    borderColor: t.borderBase,
    borderRadius: 22,
    backgroundColor: t.borderBase,
  },
  control: {
    width: 32,
    height: 32,
    borderRadius: "50%",
  },
  draft: {
    width: 120,
    height: 10,
    borderRadius: 5,
  },
  draftSlot: { flex: 1 },
  // The Space panel's header, identity and view switcher, in its own spacing.
  panelHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: 40,
    flexShrink: 0,
    paddingInline: 4,
  },
  panelIdentity: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 14,
    flexShrink: 0,
    paddingTop: 12,
    paddingBottom: 20,
  },
  panelAvatar: {
    width: 72,
    height: 72,
    borderRadius: "50%",
  },
  panelName: {
    width: 120,
    height: 28,
    borderRadius: 14,
  },
  panelSegments: {
    height: 40,
    marginInline: 8,
    marginBottom: 16,
    borderRadius: 20,
  },
  panelRows: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  panelRow: {
    height: 28,
    borderRadius: 10,
  },
})
