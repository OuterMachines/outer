import { styles as s0 } from "#components/settings-account-card/settings-account-card.stylex"
import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import { Text } from "#components/text/text"

const monogramOf = (name: string): string =>
  name
    .split(/\s+/u)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("")

/** The account card at the top of General: who is signed in. */
export function SettingsAccountCard({
  name,
  description,
  control,
  monogram,
}: {
  readonly name: string
  readonly description: string
  readonly control?: ReactNode
  /** Replaces the initials derived from the name. */
  readonly monogram?: string
}) {
  return (
    <div {...stylex.props(s0.card)} role="group" aria-label={name}>
      <span {...stylex.props(s0.monogram)} aria-hidden="true">
        {monogram ?? monogramOf(name)}
      </span>
      <span {...stylex.props(s0.copy)}>
        <Text size="label" truncate="wide">
          {name}
        </Text>
        <Text size="micro" tone="subtle" truncate="wide">
          {description}
        </Text>
      </span>
      {control}
    </div>
  )
}
