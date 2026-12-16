import { styles as s0 } from "#components/task-brief/task-brief.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useState } from "react"
import { Icon } from "#components/icon/icon"

export function TaskBrief({
  author,
  label,
  children,
  attachments,
  spacing = 0,
}: {
  readonly author: string
  readonly label?: string
  readonly children: string
  readonly attachments?: ReactNode
  readonly spacing?: number
}) {
  const [open, setOpen] = useState(false)
  return (
    <div {...stylex.props(s0.message, s0.spacing(spacing))}>
      <button
        type="button"
        {...stylex.props(s0.brief)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span {...stylex.props(s0.label)}>
          <span {...stylex.props(s0.chevron, open && s0.chevronOpen)}>
            <Icon name="chevron" size={12} tone="inherit" />
          </span>
          <span {...stylex.props(s0.labelText)}>
            {label ?? `Message from ${author}`}
          </span>
        </span>
        <span {...stylex.props(s0.body, !open && s0.clamped)}>{children}</span>
      </button>
      {attachments}
    </div>
  )
}
