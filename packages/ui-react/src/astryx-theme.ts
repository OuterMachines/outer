import { defineTheme } from "@astryxdesign/core/theme"

const selectorPopup = {
  base: {
    backgroundColor:
      "color-mix(in srgb, light-dark(var(--outer-surface-raised-fallback), color-mix(in srgb, var(--outer-surface-raised-fallback) 93%, var(--outer-foreground-base) 7%)) 96%, transparent)",
    backdropFilter: "blur(24px) saturate(140%)",
    WebkitBackdropFilter: "blur(24px) saturate(140%)",
    border:
      "1px solid color-mix(in srgb, var(--outer-foreground-base) 12%, transparent)",
    borderRadius: "10px",
    minWidth: "160px",
    boxShadow:
      "inset 0 1px 0 light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 5%)), 0 0 0 0.5px light-dark(rgb(0 0 0 / 0%), rgb(0 0 0 / 30%)), 0 12px 32px light-dark(rgb(0 0 0 / 13%), rgb(0 0 0 / 32%))",
    color: "var(--outer-foreground-base)",
    fontSize: "13px",
    lineHeight: "18px",
    fontWeight: "var(--outer-font-ui-regular-weight)",
    overflow: "hidden",
    "--color-overlay-hover":
      "color-mix(in srgb, var(--outer-foreground-base) 14%, transparent)",
  },
} as const

const selectorSearch = {
  base: {
    minHeight: "28px",
    marginTop: "5px",
    marginInline: "5px",
    paddingInline: "8px",
    borderRadius: "7px",
    backgroundColor:
      "color-mix(in srgb, var(--outer-foreground-base) 8%, transparent)",
    boxShadow:
      "inset 0 0 0 1px color-mix(in srgb, var(--outer-foreground-base) 6%, transparent)",
    color: "var(--outer-foreground-subtle)",
  },
} as const

export const outerTheme = defineTheme({
  name: "astryx-theme",
  components: {
    "selector-popup": selectorPopup,
    "multi-selector-popup": selectorPopup,
    selector: {
      "variant:input": {
        backgroundColor:
          "color-mix(in srgb, var(--outer-surface-raised-fallback) 88%, var(--outer-foreground-base) 12%)",
        border: "1px solid var(--outer-border-strong)",
        borderRadius: "8px",
        boxShadow: "none",
        fontWeight: "var(--outer-font-ui-regular-weight)",
        transitionProperty: "background-color, border-color",
        transitionDuration: "120ms",
        ":not([data-disabled]):hover": {
          backgroundColor:
            "color-mix(in srgb, var(--outer-surface-raised-fallback) 82%, var(--outer-foreground-base) 18%)",
          borderColor:
            "color-mix(in srgb, var(--outer-foreground-base) 24%, transparent)",
        },
        ":not([data-disabled]):active": {
          backgroundColor:
            "color-mix(in srgb, var(--outer-surface-raised-fallback) 78%, var(--outer-foreground-base) 22%)",
        },
      },
    },
    "selector-search": selectorSearch,
    "multi-selector-search": selectorSearch,
    "selector-check": {
      base: { color: "var(--outer-foreground-base)" },
    },
    tooltip: {
      base: {
        backgroundColor:
          "color-mix(in srgb, color-mix(in srgb, var(--outer-surface-raised-fallback) 90%, var(--outer-foreground-base) 10%) 97%, transparent)",
        backdropFilter: "blur(24px) saturate(140%)",
        WebkitBackdropFilter: "blur(24px) saturate(140%)",
        border:
          "1px solid color-mix(in srgb, var(--outer-foreground-base) 12%, transparent)",
        borderRadius: "6px",
        boxShadow: "0 0 0 0.5px rgb(0 0 0 / 30%), 0 4px 14px rgb(0 0 0 / 30%)",
        color: "var(--outer-foreground-base)",
        // Compact label metrics: the layer's own content wrapper already
        // pads 4px block and 8px inline, so the surface adds none. A 16px
        // line on 12px text keeps the glyph box tight, which is what stops
        // the text from reading as if it sat high in the bubble.
        fontSize: "12px",
        lineHeight: "16px",
        paddingBlock: "0",
        paddingInline: "0",
      },
    },
  },
  tokens: {
    "--color-accent": "var(--outer-accent-base)",
    "--color-accent-muted": "var(--outer-accent-surface)",
    "--color-on-accent": "var(--outer-accent-on-solid)",
    "--color-background-surface": "var(--outer-surface-raised)",
    "--color-background-body": "var(--outer-surface-canvas)",
    "--color-background-muted": "var(--outer-surface-chrome)",
    "--color-background-card": "var(--outer-surface-raised)",
    "--color-background-popover":
      "color-mix(in srgb, var(--outer-surface-raised) 82%, var(--outer-foreground-base) 18%)",
    "--color-text-primary": "var(--outer-foreground-base)",
    "--color-text-secondary": "var(--outer-foreground-muted)",
    "--color-text-disabled": "var(--outer-foreground-subtle)",
    "--color-text-accent": "var(--outer-accent-on-surface)",
    "--color-icon-primary": "var(--outer-foreground-base)",
    "--color-icon-secondary": "var(--outer-foreground-muted)",
    "--color-icon-disabled": "var(--outer-foreground-subtle)",
    "--color-icon-accent": "var(--outer-accent-on-surface)",
    "--color-success": "var(--outer-positive-solid)",
    "--color-success-muted": "var(--outer-positive-surface)",
    "--color-on-success": "var(--outer-positive-foreground)",
    "--color-error": "var(--outer-critical-solid)",
    "--color-error-muted": "var(--outer-critical-surface)",
    "--color-on-error": "var(--outer-critical-foreground)",
    "--color-warning": "var(--outer-attention-solid)",
    "--color-warning-muted": "var(--outer-attention-surface)",
    "--color-on-warning": "var(--outer-attention-foreground)",
    "--color-border": "var(--outer-border-base)",
    "--color-border-emphasized": "var(--outer-border-strong)",
    "--focus-outline-color": "var(--outer-focus-ring)",
    "--font-family-body": "var(--outer-font-ui-family)",
    "--font-family-heading": "var(--outer-font-ui-family)",
    "--font-family-code": "var(--outer-font-code-family)",
    "--font-weight-normal": "var(--outer-font-ui-regular-weight)",
    "--font-weight-medium": "var(--outer-font-ui-strong-weight)",
    "--font-weight-semibold": "var(--outer-font-ui-strong-weight)",
    "--font-weight-bold": "var(--outer-font-ui-strong-weight)",
    "--text-code-weight": "var(--outer-font-code-regular-weight)",
  },
})
