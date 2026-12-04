import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import { styles as s } from "#components/setup-section/setup-section.stylex"

export function SetupSection({
  label,
  hint,
  accessory,
  spaced = false,
  children,
}: {
  readonly label?: string
  readonly hint?: string
  readonly accessory?: ReactNode
  readonly spaced?: boolean
  readonly children: ReactNode
}) {
  return (
    <section {...stylex.props(s.section, spaced && s.spaced)}>
      {label ? (
        <div {...stylex.props(s.header, accessory !== undefined && s.centered)}>
          <h2 {...stylex.props(s.label)}>{label}</h2>
          {accessory ??
            (hint ? <span {...stylex.props(s.hint)}>{hint}</span> : null)}
        </div>
      ) : null}
      {children}
    </section>
  )
}

export function SetupNote({ children }: { readonly children: ReactNode }) {
  return (
    <div {...stylex.props(s.anchored)}>
      <div {...stylex.props(s.note)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            x="2"
            y="3"
            width="12"
            height="8.5"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path
            d="M5.5 13.5H10.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
        <p {...stylex.props(s.noteText)}>{children}</p>
      </div>
    </div>
  )
}

export function SetupProgressBar({
  label,
  fraction,
  caption,
}: {
  readonly label: string
  readonly fraction: number
  readonly caption?: string
}) {
  const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100)
  return (
    <div {...stylex.props(s.progress)}>
      <div
        {...stylex.props(s.track)}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div {...stylex.props(s.fill(fraction))} />
      </div>
      {caption ? <p {...stylex.props(s.caption)}>{caption}</p> : null}
    </div>
  )
}
