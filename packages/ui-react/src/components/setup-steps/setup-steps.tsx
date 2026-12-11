import * as stylex from "@stylexjs/stylex"
import { Fragment } from "react"
import { Icon } from "#components/icon/icon"
import { SettingsGroup } from "#components/settings-group/settings-group"
import { styles as s } from "#components/setup-steps/setup-steps.stylex"

export type SetupStepView = {
  readonly text: string
  readonly link?: {
    readonly label: string
    readonly url?: string
    readonly plugin?: string
  }
}

const URL_PATTERN = /(https?:\/\/[^\s]+[^\s.,;:!?)])/u

function isSafeHttpUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.username === "" &&
    parsed.password === ""
  )
}

export function LinkedText({ text }: { readonly text: string }) {
  return (
    <span {...stylex.props(s.text)}>
      {text.split(URL_PATTERN).map((part, index) =>
        index % 2 === 1 ? (
          <a
            key={`${index}:${part}`}
            href={part}
            target="_blank"
            rel="noreferrer"
            {...stylex.props(s.link)}
          >
            {part}
          </a>
        ) : (
          <Fragment key={`${index}:${part}`}>{part}</Fragment>
        ),
      )}
    </span>
  )
}

export function SetupSteps({
  label,
  description,
  steps,
  onOpenPlugin,
}: {
  readonly label: string
  readonly description: string | null
  readonly steps: ReadonlyArray<SetupStepView>
  readonly onOpenPlugin: (pluginId: string) => void
}) {
  return (
    <SettingsGroup label={label} variant="page">
      {description === null ? null : (
        <p {...stylex.props(s.description)}>
          <LinkedText text={description} />
        </p>
      )}
      {steps.length === 0 ? null : (
        <ol {...stylex.props(s.list)}>
          {steps.map((step, index) => (
            <li key={`${index}:${step.text}`} {...stylex.props(s.step)}>
              <LinkedText text={step.text} />
              {step.link?.url === undefined ||
              !isSafeHttpUrl(step.link.url) ? null : (
                <span {...stylex.props(s.action)}>
                  <a
                    href={step.link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    {...stylex.props(s.link, s.actionLink)}
                  >
                    {step.link.label}
                    <Icon name="external" size={12} tone="inherit" />
                  </a>
                </span>
              )}
              {step.link?.plugin === undefined ? null : (
                <span {...stylex.props(s.action)}>
                  <button
                    type="button"
                    onClick={() => {
                      if (step.link?.plugin !== undefined)
                        onOpenPlugin(step.link.plugin)
                    }}
                    {...stylex.props(s.link)}
                  >
                    {step.link.label}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </SettingsGroup>
  )
}
