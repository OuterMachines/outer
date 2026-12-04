import { styles as s0 } from "#components/inspector-header/inspector-header.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { Button } from "#components/button/button"
import { IconButton } from "#components/icon-button/icon-button"
import { Text } from "#components/text/text"

export function InspectorHeader({
  title,
  onBack,
  onOpen,
  actions,
}: {
  readonly title: string
  readonly onBack?: () => void
  readonly onOpen?: () => void
  readonly actions?: ReactNode
}) {
  return (
    <header {...stylex.props(s0.header)}>
      {onBack === undefined ? null : (
        <IconButton
          icon="back"
          label="Back to list"
          size="compact"
          onPress={onBack}
        />
      )}
      <span {...stylex.props(s1.grow, s1.truncate)}>
        {onOpen === undefined ? (
          <Text size="label" strong truncate>
            {title}
          </Text>
        ) : (
          <Button variant="ghost" onPress={onOpen}>
            <Text size="label" truncate>
              {title}
            </Text>
            <Icon name="external" size={12} />
          </Button>
        )}
      </span>
      {actions}
    </header>
  )
}
