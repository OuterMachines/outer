import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

const tint = (percent: number) =>
  `color-mix(in srgb, currentColor ${percent}%, transparent)`

export const styles = stylex.create({
  surroundings: {
    "--outer-thread-foreground-base": t.foregroundBase,
    "--outer-thread-foreground-muted": t.foregroundMuted,
    "--outer-thread-foreground-subtle": t.foregroundSubtle,
    "--outer-thread-accent-on-surface": t.accentOnSurface,
    "--outer-thread-border-base": t.borderBase,
    "--outer-thread-border-strong": t.borderStrong,
  },
  layer: {
    "--outer-foreground-base": "var(--outer-thread-foreground-base)",
    "--outer-foreground-muted": "var(--outer-thread-foreground-muted)",
    "--outer-foreground-subtle": "var(--outer-thread-foreground-subtle)",
    "--outer-accent-on-surface": "var(--outer-thread-accent-on-surface)",
    "--outer-border-base": "var(--outer-thread-border-base)",
    "--outer-border-strong": "var(--outer-thread-border-strong)",
  },
  chip: {
    backgroundColor: {
      default: tint(12),
      ":hover": tint(18),
      ":active": tint(24),
    },
    backgroundImage: "none",
    boxShadow: `inset 0 0 0 1px ${tint(10)}`,
  },
  staticChip: {
    backgroundColor: tint(12),
  },
})
