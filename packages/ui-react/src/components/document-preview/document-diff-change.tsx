import * as stylex from "@stylexjs/stylex"
import { styles as s } from "#components/document-preview/document-diff.stylex"

export type DiffFileSummary = {
  readonly path: string
  readonly previousPath?: string
  readonly change: "added" | "deleted" | "modified" | "renamed"
  readonly binary: boolean
  readonly additions: number
  readonly deletions: number
  readonly lines: number
  readonly sizeBytes: number
}

export const changedLines = (files: ReadonlyArray<DiffFileSummary>) =>
  files.reduce(
    (sum, file) => ({
      added: sum.added + file.additions,
      removed: sum.removed + file.deletions,
    }),
    { added: 0, removed: 0 },
  )

const changeLabels = {
  added: "Added",
  deleted: "Deleted",
  modified: "Modified",
  renamed: "Renamed",
} as const satisfies Record<DiffFileSummary["change"], string>

export const fileChangeLabel = (file: DiffFileSummary) =>
  file.change === "renamed" && file.additions + file.deletions > 0
    ? "Renamed and modified"
    : changeLabels[file.change]

const changeMarks = {
  added: { letter: "A", style: s.markAdded },
  deleted: { letter: "D", style: s.markRemoved },
  modified: { letter: "M", style: s.markModified },
  renamed: { letter: "R", style: s.markModified },
} as const

export function DiffChangeMark({
  change,
}: {
  readonly change: DiffFileSummary["change"]
}) {
  const mark = changeMarks[change]
  return (
    <span {...stylex.props(s.mark, mark.style)} aria-hidden="true">
      {mark.letter}
    </span>
  )
}

export function DiffCounts({
  added,
  removed,
}: {
  readonly added: number
  readonly removed: number
}) {
  return (
    <span {...stylex.props(s.counts)}>
      {added > 0 ? <span {...stylex.props(s.added)}>+{added}</span> : null}
      {removed > 0 ? (
        <span {...stylex.props(s.removed)}>−{removed}</span>
      ) : null}
    </span>
  )
}
