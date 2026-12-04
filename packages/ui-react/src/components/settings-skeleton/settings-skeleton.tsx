import { styles as s0 } from "#components/settings-skeleton/settings-skeleton.stylex"
import { styles as s1 } from "#components/space-thread-pane/space-thread-skeleton.stylex"
import { styles as s2 } from "#components/settings-group/settings-group.stylex"
import { styles as s3 } from "#components/settings-row/settings-row.stylex"
import { styles as s4 } from "#components/settings-account-card/settings-account-card.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export type SettingsSkeletonControl =
  | "switch"
  | "select"
  | "button"
  | "value"
  | "swatches"
  | "shortcut"
  | "share"

export interface SettingsSkeletonRow {
  readonly control?: SettingsSkeletonControl
  readonly leading?: "mark" | "legend"
  readonly description?: boolean
  readonly stacked?: boolean
}

const TITLE_WIDTHS = ["32%", "24%", "40%", "28%", "36%", "21%"] as const
const DESCRIPTION_WIDTHS = ["56%", "44%", "62%", "50%", "38%"] as const
const SWATCHES = 14

const widthAt = (widths: ReadonlyArray<string>, index: number) =>
  widths[index % widths.length] ?? "30%"

function Block({ xstyle }: { readonly xstyle: stylex.StyleXStyles }) {
  return <span {...stylex.props(s1.block, s0.block, xstyle)} />
}

function SkeletonControl({
  control,
}: {
  readonly control: SettingsSkeletonControl
}) {
  switch (control) {
    case "swatches":
      return (
        <span {...stylex.props(s0.swatches)}>
          {Array.from({ length: SWATCHES }, (_, index) => (
            <Block key={index} xstyle={s0.swatch} />
          ))}
        </span>
      )
    case "share":
      return (
        <span {...stylex.props(s0.share)}>
          <Block xstyle={s0.shareTrack} />
          <Block xstyle={s0.shareFigure} />
          <Block xstyle={s0.shareFigure} />
        </span>
      )
    default:
      return <Block xstyle={s0[control]} />
  }
}

function SkeletonRow({
  row,
  index,
}: {
  readonly row: SettingsSkeletonRow
  readonly index: number
}) {
  const description = row.description ?? true
  if (row.stacked)
    return (
      <div {...stylex.props(s0.stacked)}>
        <Block xstyle={s0.bar(widthAt(TITLE_WIDTHS, index), 10)} />
        <Block xstyle={s0.field} />
        {description ? (
          <Block xstyle={s0.bar(widthAt(DESCRIPTION_WIDTHS, index), 8)} />
        ) : null}
      </div>
    )
  return (
    <div {...stylex.props(s3.row, s3.pageRow)}>
      {row.leading === undefined ? null : <Block xstyle={s0[row.leading]} />}
      <span {...stylex.props(s0.copy)}>
        <Block xstyle={s0.bar(widthAt(TITLE_WIDTHS, index), 10)} />
        {description ? (
          <Block xstyle={s0.bar(widthAt(DESCRIPTION_WIDTHS, index), 8)} />
        ) : null}
      </span>
      {row.control === undefined ? null : (
        <SkeletonControl control={row.control} />
      )}
    </div>
  )
}

export function SettingsSkeleton({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div
      {...stylex.props(s0.skeleton, s1.skeleton)}
      role="status"
      aria-label={label}
      aria-busy="true"
    >
      {children}
    </div>
  )
}

export function SettingsGroupSkeleton({
  rows = [],
  children,
}: {
  readonly rows?: ReadonlyArray<SettingsSkeletonRow>
  readonly children?: ReactNode
}) {
  return (
    <div {...stylex.props(s2.section, s2.pageSection)} aria-hidden="true">
      <div {...stylex.props(s2.label, s2.pageLabel)}>
        <Block xstyle={s0.groupLabel} />
      </div>
      <div {...stylex.props(s2.group, s2.pageGroup)}>
        {rows.map((row, index) => (
          <SkeletonRow key={index} row={row} index={index} />
        ))}
        {children}
      </div>
    </div>
  )
}

export function SettingsAccountCardSkeleton() {
  return (
    <div {...stylex.props(s4.card)} aria-hidden="true">
      <Block xstyle={s0.monogram} />
      <span {...stylex.props(s4.copy, s0.copy)}>
        <Block xstyle={s0.bar("22%", 11)} />
        <Block xstyle={s0.bar("34%", 8)} />
      </span>
      <SkeletonControl control="button" />
    </div>
  )
}

export function SettingsSkeletonBar({
  width,
  height,
}: {
  readonly width: string
  readonly height: number
}) {
  return <Block xstyle={s0.bar(width, height)} />
}

export function SettingsSearchSkeleton() {
  return (
    <span aria-hidden="true">
      <Block xstyle={s0.search} />
    </span>
  )
}

export function SettingsControlSkeleton({
  control,
}: {
  readonly control: SettingsSkeletonControl
}) {
  return (
    <span {...stylex.props(s0.control, s1.skeleton)} aria-hidden="true">
      <SkeletonControl control={control} />
    </span>
  )
}
