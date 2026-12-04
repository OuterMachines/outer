import { styles as s0 } from "#components/separator/separator.stylex"
import * as stylex from "@stylexjs/stylex"

export function Separator() {
  return <hr {...stylex.props(s0.separator)} />
}
