import { styles as s0 } from "#components/shortcut-hint/shortcut-hint.stylex"
import * as stylex from "@stylexjs/stylex"

export function ShortcutHint({ keys }: { readonly keys: string }) {
  return <kbd {...stylex.props(s0.key)}>{keys}</kbd>
}
