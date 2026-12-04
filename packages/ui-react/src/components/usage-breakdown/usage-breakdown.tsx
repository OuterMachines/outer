import { styles as s0 } from "#components/usage-breakdown/usage-breakdown.stylex"
import { styles as s1 } from "#components/space-thread-pane/space-thread-skeleton.stylex"
import { styles as s2 } from "#components/settings-skeleton/settings-skeleton.stylex"
import * as stylex from "@stylexjs/stylex"
import { CheckboxMenu } from "#components/checkbox-menu/checkbox-menu"
import { ChoiceInput } from "#components/form-field/form-field"
import { SettingsGroup } from "#components/settings-group/settings-group"
import { SettingsRow } from "#components/settings-row/settings-row"
import {
  SettingsGroupSkeleton,
  SettingsSkeleton,
} from "#components/settings-skeleton/settings-skeleton"
import { Text } from "#components/text/text"
import { useState } from "react"

export interface UsageBreakdownTokens {
  readonly input: number
  readonly output: number
  readonly cacheWrite: number
  readonly cacheRead: number
}

export interface UsageBreakdownRow {
  readonly id: string
  readonly name: string
  readonly models: ReadonlyArray<string>
  readonly tokens: UsageBreakdownTokens
  readonly costUsdMicros: number
  readonly lastActivityAt: string
}

export interface UsageBreakdownChoice {
  readonly value: string
  readonly label: string
}

type TokenKind = keyof UsageBreakdownTokens

const SORTS = [
  { value: "share", label: "Share" },
  { value: "recent", label: "Recent" },
  { value: "cache", label: "Cache hit" },
  { value: "cost", label: "Cost" },
  { value: "name", label: "Name" },
] as const
type SortId = (typeof SORTS)[number]["value"]

const TOKEN_KINDS: ReadonlyArray<{
  readonly kind: TokenKind
  readonly label: string
}> = [
  { kind: "input", label: "Input" },
  { kind: "output", label: "Output" },
  { kind: "cacheWrite", label: "Cache write" },
  { kind: "cacheRead", label: "Cache read" },
]

const VISIBLE_ROWS = 8

const compactNumber = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
})
const fullNumber = new Intl.NumberFormat(undefined)
const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
})
const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
})

const totalOf = (tokens: UsageBreakdownTokens) =>
  tokens.input + tokens.output + tokens.cacheWrite + tokens.cacheRead

const cacheHitOf = (tokens: UsageBreakdownTokens) => {
  const read = tokens.input + tokens.cacheWrite + tokens.cacheRead
  return read > 0 ? tokens.cacheRead / read : undefined
}

const cacheWriteUnreported = (tokens: UsageBreakdownTokens) =>
  tokens.cacheWrite === 0 && tokens.cacheRead > 0

const formatShare = (share: number | undefined) =>
  share === undefined ? "—" : percent.format(share)

const formatCost = (usdMicros: number) =>
  usdMicros > 0 && usdMicros < 10_000
    ? `<${dollars.format(0.01)}`
    : dollars.format(usdMicros / 1_000_000)

const ago = (instant: string, now: number) => {
  const parsed = Date.parse(instant)
  if (Number.isNaN(parsed)) return undefined
  const minutes = Math.max(0, Math.floor((now - parsed) / 60_000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

const sortValue = (row: UsageBreakdownRow, sort: SortId): number | string => {
  switch (sort) {
    case "share":
      return totalOf(row.tokens)
    case "recent":
      return Date.parse(row.lastActivityAt) || 0
    case "cache":
      return cacheHitOf(row.tokens) ?? -1
    case "cost":
      return row.costUsdMicros
    case "name":
      return row.name.toLocaleLowerCase()
  }
  return 0
}

const compareRows =
  (sort: SortId) => (left: UsageBreakdownRow, right: UsageBreakdownRow) => {
    const a = sortValue(left, sort)
    const b = sortValue(right, sort)
    return typeof a === "string" && typeof b === "string"
      ? a.localeCompare(b)
      : Number(b) - Number(a)
  }

const Stat = ({
  label,
  value,
}: {
  readonly label: string
  readonly value: string
}) => (
  <div {...stylex.props(s0.stat)}>
    <dt>
      <Text size="micro" tone="subtle">
        {label}
      </Text>
    </dt>
    <dd {...stylex.props(s0.statValue)}>
      <Text size="label" strong>
        {value}
      </Text>
    </dd>
  </div>
)

export function UsageBreakdown({
  scopeLabel,
  listLabel,
  count,
  tokens,
  costUsdMicros,
  models,
  modelFilters,
  onModelFiltersChange,
  rows,
  rowsLeftOut,
  costNotes = [],
  emptyLabel,
  period,
  periods,
  onPeriodChange,
}: {
  readonly scopeLabel: string
  readonly listLabel: string
  readonly count: number
  readonly tokens: UsageBreakdownTokens
  readonly costUsdMicros: number
  readonly models: ReadonlyArray<string>
  readonly modelFilters: ReadonlyArray<string>
  readonly onModelFiltersChange: (models: ReadonlyArray<string>) => void
  readonly rows: ReadonlyArray<UsageBreakdownRow>
  readonly rowsLeftOut: number
  readonly costNotes?: ReadonlyArray<string>
  readonly emptyLabel: string
  readonly period: string
  readonly periods: ReadonlyArray<UsageBreakdownChoice>
  readonly onPeriodChange: (period: string) => void
}) {
  const [sort, setSort] = useState<SortId>("share")
  const [expanded, setExpanded] = useState(false)
  const [now] = useState(() => Date.now())
  const total = totalOf(tokens)
  const shownModels = modelFilters.filter((name) => models.includes(name))
  const sorted = rows
    .filter(
      (row) =>
        shownModels.length === 0 ||
        row.models.some((name) => shownModels.includes(name)),
    )
    .sort(compareRows(sort))
  const shown = expanded ? sorted : sorted.slice(0, VISIBLE_ROWS)
  const hidden = sorted.length - shown.length
  const listNoun = listLabel.toLocaleLowerCase()
  return (
    <>
      <SettingsGroup label={scopeLabel} variant="page">
        <ChoiceInput
          presentation="settings-page"
          label="Period"
          description="The window these numbers cover."
          value={period}
          choices={periods}
          onValueChange={onPeriodChange}
        />
        <div {...stylex.props(s0.summary)}>
          <dl {...stylex.props(s0.stats)}>
            <Stat label={listLabel} value={fullNumber.format(count)} />
            <Stat label="Tokens" value={compactNumber.format(total)} />
            <Stat label="Cache hit" value={formatShare(cacheHitOf(tokens))} />
            <Stat label="Cost" value={formatCost(costUsdMicros)} />
          </dl>
          <div {...stylex.props(s0.bar)} aria-hidden="true">
            {TOKEN_KINDS.map(({ kind }) => (
              <span
                key={kind}
                {...stylex.props(
                  s0.segment(total > 0 ? tokens[kind] / total : 0),
                  s0[kind],
                )}
              />
            ))}
          </div>
          {costNotes.length > 0 ? (
            <div {...stylex.props(s0.notes)}>
              {costNotes.map((note) => (
                <Text key={note} size="micro" tone="subtle">
                  {note}
                </Text>
              ))}
            </div>
          ) : null}
        </div>
      </SettingsGroup>
      <SettingsGroup label="Breakdown" variant="page">
        {models.length === 0 ? null : (
          <SettingsRow
            variant="page"
            title={models.length === 1 ? "Model" : "Models"}
            control={{ kind: "value", value: models.join(", ") }}
          />
        )}
        {TOKEN_KINDS.map(({ kind, label }) =>
          kind === "cacheWrite" && cacheWriteUnreported(tokens) ? (
            <SettingsRow
              key={kind}
              variant="page"
              leading={<span {...stylex.props(s0.swatch, s0[kind])} />}
              title={label}
              description="Providers such as OpenAI cache on their own and report only cache reads. Writing the cache costs nothing there."
              control={{ kind: "value", value: "Not reported" }}
            />
          ) : (
            <SettingsRow
              key={kind}
              variant="page"
              leading={<span {...stylex.props(s0.swatch, s0[kind])} />}
              title={label}
              description={`${fullNumber.format(tokens[kind])} tokens`}
              control={{
                kind: "value",
                value: `${compactNumber.format(tokens[kind])} · ${formatShare(total > 0 ? tokens[kind] / total : undefined)}`,
              }}
            />
          ),
        )}
      </SettingsGroup>
      <SettingsGroup
        label={listLabel}
        variant="page"
        action={
          models.length < 2 ? undefined : (
            <CheckboxMenu
              label="Filter by model"
              presentation="filter"
              choices={models.map((name) => ({
                value: name,
                label: name,
                checked: shownModels.includes(name),
              }))}
              onValuesChange={onModelFiltersChange}
            />
          )
        }
      >
        <ChoiceInput
          presentation="settings-page"
          label="Sort by"
          value={sort}
          choices={SORTS}
          onValueChange={(value) => {
            const next = SORTS.find((option) => option.value === value)
            if (next) setSort(next.value)
          }}
        />
        {rows.length === 0 ? (
          <SettingsRow
            variant="page"
            title={emptyLabel}
            control={{ kind: "value", value: "" }}
          />
        ) : (
          shown.map((row) => {
            const rowTotal = totalOf(row.tokens)
            const share = total > 0 ? rowTotal / total : 0
            return (
              <SettingsRow
                key={row.id}
                variant="page"
                title={row.name}
                description={[
                  row.models.length === 0 ? undefined : row.models.join(", "),
                  ago(row.lastActivityAt, now),
                  `${formatShare(cacheHitOf(row.tokens))} cache hit`,
                  formatCost(row.costUsdMicros),
                ]
                  .filter((part) => part !== undefined)
                  .join(" · ")}
                control={{
                  kind: "custom",
                  node: (
                    <span {...stylex.props(s0.figures)}>
                      <span {...stylex.props(s0.shareTrack)} aria-hidden="true">
                        <span {...stylex.props(s0.shareFill(share))} />
                      </span>
                      <span {...stylex.props(s0.figure(52))}>
                        <Text size="micro" tone="muted">
                          {compactNumber.format(rowTotal)}
                        </Text>
                      </span>
                      <span {...stylex.props(s0.figure(32))}>
                        <Text size="micro" tone="subtle">
                          {percent.format(share)}
                        </Text>
                      </span>
                    </span>
                  ),
                }}
              />
            )
          })
        )}
        {hidden > 0 ? (
          <SettingsRow
            variant="page"
            title={`Show ${fullNumber.format(hidden)} more`}
            control={{ kind: "navigate" }}
            onPress={() => setExpanded(true)}
          />
        ) : null}
      </SettingsGroup>
      {rowsLeftOut > 0 ? (
        <div {...stylex.props(s0.notes)}>
          <Text size="micro" tone="subtle">
            {`${fullNumber.format(rowsLeftOut)} more ${listNoun} that cost the least are not listed; the totals cover every one.`}
          </Text>
        </div>
      ) : null}
    </>
  )
}

const SKELETON_LIST_ROWS = 4

export function UsageBreakdownSkeleton({ label }: { readonly label: string }) {
  return (
    <SettingsSkeleton label={label}>
      <SettingsGroupSkeleton rows={[{ control: "select" }]}>
        <div {...stylex.props(s0.summary)}>
          <div {...stylex.props(s0.stats)}>
            {TOKEN_KINDS.map(({ kind }) => (
              <div key={kind} {...stylex.props(s0.stat, s2.statSkeleton)}>
                <span {...stylex.props(s1.block, s2.block, s2.bar("44%", 8))} />
                <span
                  {...stylex.props(s1.block, s2.block, s2.bar("62%", 14))}
                />
              </div>
            ))}
          </div>
          <span {...stylex.props(s0.bar, s1.block, s2.block)} />
        </div>
      </SettingsGroupSkeleton>
      <SettingsGroupSkeleton
        rows={[
          { control: "value", description: false },
          ...TOKEN_KINDS.map(() => ({
            leading: "legend" as const,
            control: "value" as const,
          })),
        ]}
      />
      <SettingsGroupSkeleton
        rows={[
          { control: "select", description: false },
          ...Array.from({ length: SKELETON_LIST_ROWS }, () => ({
            control: "share" as const,
          })),
        ]}
      />
    </SettingsSkeleton>
  )
}
