import { styles as s0 } from "#components/keyboard-legend/keyboard-legend.stylex"
import * as stylex from "@stylexjs/stylex"
import { Text } from "#components/text/text"
import { Stack } from "#components/stack/stack"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"

export function KeyboardLegend({
  bindings,
}: {
  readonly bindings: readonly {
    readonly keys: string
    readonly label: string
  }[]
}) {
  return (
    <div {...stylex.props(s0.legend)} aria-label="Keyboard shortcuts">
      {bindings.map((binding) => (
        <Stack key={binding.label} direction="row" gap="tight">
          <ShortcutHint keys={binding.keys} />
          <Text size="micro" tone="subtle">
            {binding.label}
          </Text>
        </Stack>
      ))}
    </div>
  )
}
