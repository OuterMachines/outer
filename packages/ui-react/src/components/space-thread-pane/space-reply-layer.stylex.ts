import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  layer: { position: "absolute", inset: 0, zIndex: 4, overflow: "hidden" },
  backdrop: {
    position: "absolute",
    inset: 0,
    border: 0,
    padding: 0,
    backgroundColor: "rgb(0 0 0 / 24%)",
    backdropFilter: "blur(14px) saturate(115%)",
    WebkitBackdropFilter: "blur(14px) saturate(115%)",
  },
  close: { position: "absolute", top: 16, right: 20, zIndex: 1 },
  scroll: {
    position: "absolute",
    inset: 0,
    paddingTop: 120,
    display: "flex",
    flexDirection: "column-reverse",
    overflowY: "auto",
    overflowAnchor: "none",
    overscrollBehavior: "contain",
    paddingInline: 16,
    paddingBottom: 88,
    maskImage:
      "linear-gradient(transparent 0px, transparent 64px, black 120px, black calc(100% - 64px), transparent 100%)",
    pointerEvents: "auto",
    "::-webkit-scrollbar": { width: 5 },
  },
  bottom: (height: number) => ({ paddingBottom: height }),
  content: {
    width: "100%",
    maxWidth: 800,
    marginInline: "auto",
    display: "flex",
    flexDirection: "column",
    gap: 0,
    flexShrink: 0,
    pointerEvents: "none",
  },
  message: {
    display: "flex",
    flexDirection: "column",
    pointerEvents: "auto",
    transformOrigin: "top left",
  },
  footer: { pointerEvents: "auto", paddingTop: 24 },
})
