import { useResource } from "@outer/constellation/react-dom"
import {
  SettingsPage,
  UsageBreakdown,
  UsageBreakdownSkeleton,
} from "@outer/ui-react"
import { useState } from "react"

import { APP_SETTINGS_SECTION_COPY } from "#internal/app-settings-contract"
import {
  type UsagePeriod,
  type UsageReport,
  UsageReportResource,
} from "#usage-data"

const PERIODS: ReadonlyArray<{
  readonly value: UsagePeriod
  readonly label: string
}> = [
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "Last 30 days" },
  { value: "all", label: "All time" },
]

const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
})

const costNotesOf = (report: UsageReport): ReadonlyArray<string> => [
  ...(report.subscriptionUsdMicros > 0
    ? [
        `${dollars.format(report.subscriptionUsdMicros / 1_000_000)} of this cost is at list price for work your subscriptions cover.`,
      ]
    : []),
  ...(report.unpricedCalls > 0
    ? [
        `${report.unpricedCalls} ${report.unpricedCalls === 1 ? "model call has" : "model calls have"} no known price and ${report.unpricedCalls === 1 ? "is" : "are"} left out of the cost.`,
      ]
    : []),
]

const UsageReportView = ({ space }: { readonly space: string | undefined }) => {
  const [period, setPeriod] = useState<UsagePeriod>("month")
  const [modelFilters, setModelFilters] = useState<ReadonlyArray<string>>([])
  const state = useResource(
    UsageReportResource,
    space === undefined
      ? { version: 1, scope: "all", period }
      : { version: 1, scope: "space", space, period },
  )
  switch (state.status) {
    case "ready":
    case "refreshing": {
      const report = state.value
      return (
        <UsageBreakdown
          scopeLabel={space === undefined ? "All Spaces" : "This Space"}
          listLabel={space === undefined ? "Spaces" : "Tasks"}
          count={report.rows.length + report.rowsLeftOut}
          tokens={report.tokens}
          costUsdMicros={report.costUsdMicros}
          models={report.models}
          modelFilters={modelFilters}
          onModelFiltersChange={setModelFilters}
          rowsLeftOut={report.rowsLeftOut}
          costNotes={costNotesOf(report)}
          rows={report.rows.map((row) => ({
            id: row.id,
            name: row.name,
            models: row.models,
            tokens: row.tokens,
            costUsdMicros: row.costUsdMicros,
            lastActivityAt: row.lastActivityAt,
          }))}
          emptyLabel={
            space === undefined
              ? "No model use in this period."
              : "No task in this Space used a model in this period."
          }
          period={period}
          periods={PERIODS}
          onPeriodChange={(value) => {
            const next = PERIODS.find((choice) => choice.value === value)
            if (next) setPeriod(next.value)
          }}
        />
      )
    }
    case "pending":
      return <UsageBreakdownSkeleton label="Loading usage" />
    case "disabled":
    case "failed":
      return (
        <p role="alert">Usage is unavailable. Reopen this page to try again.</p>
      )
    default:
      return state satisfies never
  }
}

export const SpaceUsageSettingsPage = ({
  space,
  name,
}: {
  readonly space: string
  readonly name: string
}) => {
  return (
    <SettingsPage
      title="Usage"
      description={`Tokens and cost of the tasks in ${name}.`}
    >
      <UsageReportView space={space} />
    </SettingsPage>
  )
}

export const UsageSettingsPage = () => {
  const copy = APP_SETTINGS_SECTION_COPY.usage
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      <UsageReportView space={undefined} />
    </SettingsPage>
  )
}
