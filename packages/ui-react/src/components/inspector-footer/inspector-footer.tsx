import { styles as s0 } from "#components/inspector-footer/inspector-footer.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { Button } from "#components/button/button"
import { Text } from "#components/text/text"

export function InspectorFooter({
  linkLabel,
  onCopyLink,
  status,
}: {
  readonly linkLabel: string
  readonly onCopyLink: () => void
  readonly status: string
}) {
  return (
    <footer {...stylex.props(s0.footer)}>
      <Button variant="ghost" onPress={onCopyLink}>
        <Icon name="link" size={14} />
        {linkLabel}
      </Button>
      <Text size="micro" tone="subtle">
        {status}
      </Text>
    </footer>
  )
}
