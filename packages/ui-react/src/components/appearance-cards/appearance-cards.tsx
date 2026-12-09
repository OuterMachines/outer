import { styles as s0 } from "#components/appearance-cards/appearance-cards.stylex"
import * as stylex from "@stylexjs/stylex"

export type AppearanceCardsValue = "system" | "light" | "dark"

const OPTIONS: ReadonlyArray<AppearanceCardsValue> = ["system", "light", "dark"]

const Thumbnail = ({ value }: { readonly value: AppearanceCardsValue }) =>
  value === "system" ? (
    <span {...stylex.props(s0.thumbnail)} aria-hidden="true">
      <span {...stylex.props(s0.half, s0.lightSurface)}>
        <span
          {...stylex.props(s0.window, s0.lightWindow, s0.systemLightWindow)}
        />
      </span>
      <span {...stylex.props(s0.half, s0.darkSurface)}>
        <span
          {...stylex.props(s0.window, s0.darkWindow, s0.systemDarkWindow)}
        />
      </span>
    </span>
  ) : (
    <span {...stylex.props(s0.thumbnail)} aria-hidden="true">
      <span
        {...stylex.props(
          s0.whole,
          value === "light" ? s0.lightSurface : s0.darkSurface,
        )}
      >
        <span
          {...stylex.props(
            s0.window,
            value === "light" ? s0.lightWindow : s0.darkWindow,
            s0.wholeWindow,
          )}
        />
      </span>
    </span>
  )

/** The appearance chooser: System, Light, and Dark as thumbnail cards. */
export function AppearanceCards({
  value,
  labels = { system: "System", light: "Light", dark: "Dark" },
  onChange,
}: {
  readonly value: AppearanceCardsValue
  readonly labels?: Readonly<Record<AppearanceCardsValue, string>>
  readonly onChange: (value: AppearanceCardsValue) => void
}) {
  return (
    <div {...stylex.props(s0.group)} role="radiogroup" aria-label="Appearance">
      {OPTIONS.map((option) => {
        const selected = option === value
        return (
          <button
            key={option}
            {...stylex.props(s0.card, selected && s0.selected)}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={labels[option]}
            onClick={() => onChange(option)}
          >
            <Thumbnail value={option} />
            {labels[option]}
          </button>
        )
      })}
    </div>
  )
}
