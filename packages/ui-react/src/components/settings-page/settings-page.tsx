import { styles as s0 } from "#components/settings-page/settings-page.stylex"
import * as stylex from "@stylexjs/stylex"
import { createContext, type ReactNode, use } from "react"

export const SettingsPageNotice = createContext<ReactNode>(null)

export function SettingsPage({
  title,
  description,
  children,
  action,
  back,
  spacious = false,
}: {
  readonly title: string
  readonly description: string
  readonly spacious?: boolean
  readonly action?: ReactNode
  readonly back?: ReactNode
  readonly children?: ReactNode
}) {
  const notice = use(SettingsPageNotice)
  return (
    <section
      {...stylex.props(s0.page, spacious && s0.spacious)}
      aria-label={title}
    >
      {back ? <div {...stylex.props(s0.back)}>{back}</div> : null}
      <header {...stylex.props(s0.header, spacious && s0.spaciousHeader)}>
        <div {...stylex.props(s0.heading, spacious && s0.spaciousHeading)}>
          <h1 {...stylex.props(s0.title)}>{title}</h1>
          <p
            {...stylex.props(
              s0.description,
              spacious && s0.spaciousDescription,
            )}
          >
            {description}
          </p>
        </div>
        {action}
      </header>
      <div {...stylex.props(s0.body, spacious && s0.spacious)}>
        {notice}
        {children}
      </div>
    </section>
  )
}
