import { styles as s0 } from "#components/property-list/property-list.stylex"
import * as stylex from "@stylexjs/stylex"
import { Fragment, type ReactNode } from "react"

export function PropertyList({
  entries,
}: {
  readonly entries: readonly {
    readonly label: string
    readonly value: ReactNode
    readonly mono?: boolean
  }[]
}) {
  return (
    <dl {...stylex.props(s0.propertyList)}>
      {entries.map((entry) => (
        <Fragment key={entry.label}>
          <dt {...stylex.props(s0.propertyTerm)}>{entry.label}</dt>
          <dd
            {...stylex.props(
              s0.propertyValue,
              entry.mono === true && s0.propertyValueMono,
            )}
          >
            {entry.value}
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}
