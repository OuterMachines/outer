import { styles as s0 } from "#components/settings-group/settings-group.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useContext } from "react"
import { SettingsVariantContext } from "#components/settings-group/settings-variant"
import { Text } from "#components/text/text"

export function SettingsGroup({
  label,
  children,
  variant: chosenVariant,
  plain: chosenPlain = false,
  grow = false,
  description,
  note,
  alert,
  action,
}: {
  readonly label: string
  readonly children: ReactNode
  /** The side panel's compact metrics, or the settings page's wider card. */
  readonly variant?: "panel" | "page" | "identity"
  readonly description?: string
  /** A short line under the group, such as what it keeps private. */
  readonly note?: string
  readonly alert?: string
  readonly action?: ReactNode
  /** No bordered card around the children, for content that is its own. */
  readonly plain?: boolean
  readonly grow?: boolean
}) {
  const surround = useContext(SettingsVariantContext)
  const variant = chosenVariant ?? surround
  const plain = chosenPlain && surround === "panel"
  const page = variant === "page"
  const identity = variant === "identity"
  return (
    <section
      {...stylex.props(
        s0.section,
        page && s0.pageSection,
        identity && s0.identitySection,
        grow && s0.grow,
      )}
      aria-label={label}
    >
      <div
        {...stylex.props(
          s0.label,
          page && s0.pageLabel,
          identity && s0.identityLabel,
        )}
      >
        <Text
          size={identity ? "body" : page ? "label" : "micro"}
          tone={identity || page ? "base" : "subtle"}
          strong={identity || page}
        >
          {label}
        </Text>
        {description ? (
          <Text size="caption" tone="subtle">
            {description}
          </Text>
        ) : null}
        {action ? <div {...stylex.props(s0.action)}>{action}</div> : null}
      </div>
      <div
        {...stylex.props(
          !plain && s0.group,
          !plain && page && s0.pageGroup,
          grow && s0.growBody,
        )}
        role="group"
      >
        {children}
      </div>
      {alert ? (
        <div role="alert" {...stylex.props(s0.note, page && s0.pageNote)}>
          <Text size="caption" tone="critical">
            {alert}
          </Text>
        </div>
      ) : null}
      {note ? (
        <div {...stylex.props(s0.note, page && s0.pageNote)}>
          <Text size="caption" tone="subtle">
            {note}
          </Text>
        </div>
      ) : null}
    </section>
  )
}
