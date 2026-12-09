import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/disclosure/disclosure.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, type ReactNode } from "react"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"
import { Separator } from "#components/separator/separator"

export function Disclosure({
  label,
  count,
  open,
  onOpenChange,
  children,
  icon = "chevron",
  variant = "section",
  action,
}: {
  readonly label: string
  readonly count?: number
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly children: ReactNode
  readonly icon?: UiIconName
  readonly variant?: "section" | "plain"
  readonly action?: ReactNode
}) {
  const id = useId()
  return (
    <div {...stylex.props(s0.column, s0.gapTight)}>
      <div {...stylex.props(s1.header)}>
        <button
          {...stylex.props(
            s0.button,
            s0.ghost,
            s1.disclosure,
            variant === "plain" && s1.plain,
          )}
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onOpenChange(!open)}
        >
          {variant === "section" ? (
            <Icon name={icon} size={14} tone="subtle" />
          ) : null}
          <Text size="caption" tone="subtle">
            {label}
            {count === undefined ? "" : ` (${count})`}
          </Text>
          {variant === "section" ? (
            <span {...stylex.props(s0.grow)}>
              <Separator />
            </span>
          ) : null}
          <span {...stylex.props(s1.chevron, open && s0.chevronOpen)}>
            <Icon name="chevron" size={12} tone="subtle" />
          </span>
        </button>
        {action}
      </div>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  )
}
