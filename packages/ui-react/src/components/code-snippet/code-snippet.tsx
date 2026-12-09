import { styles as s0 } from "#components/code-snippet/code-snippet.stylex"
import * as stylex from "@stylexjs/stylex"

export function CodeSnippet({
  children,
  label,
  bounded = false,
}: {
  readonly children: string
  readonly label: string
  readonly bounded?: boolean
}) {
  return (
    <pre
      {...stylex.props(s0.code, bounded && s0.bounded)}
      aria-label={label}
      tabIndex={bounded ? 0 : undefined}
    >
      <code {...stylex.props(s0.text)}>{children}</code>
    </pre>
  )
}
