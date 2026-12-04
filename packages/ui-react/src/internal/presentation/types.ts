import { Schema } from "effect"

export type UiTone =
  | "base"
  | "muted"
  | "subtle"
  | "accent"
  | "positive"
  | "attention"
  | "critical"

export type UiControlSize = "compact" | "regular" | "touch"

export const UiSignalSchema = Schema.Literals([
  "unread",
  "running",
  "attention",
  "error",
  "complete",
])

export type UiSignal = typeof UiSignalSchema.Type

/**
 * A keyboard chord as a person reads it (`⌘B`) and as assistive technology
 * expects it (`Meta+B`, the aria-keyshortcuts grammar).
 */
export interface UiKeyboardShortcut {
  readonly label: string
  readonly aria: string
}
