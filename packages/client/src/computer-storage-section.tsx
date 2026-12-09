import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  StorageBreakdown,
  type StorageBreakdownState,
  Text,
} from "@outer/ui-react"
import { useState } from "react"

import {
  ComputerStorageRefreshAction,
  ComputerStorageResource,
} from "#computer-storage-data"

export const ComputerStorageSection = ({
  computerId,
}: {
  readonly computerId: string
}) => {
  const state = useResource(ComputerStorageResource, { version: 1, computerId })
  const refresh = useAction(ComputerStorageRefreshAction)
  const [seen, setSeen] = useState<unknown>(refresh.state.latest)
  const latest = refresh.state.latest
  const refreshing =
    refresh.state.active.length > 0 || refresh.state.queued.length > 0
  const refreshFailed =
    latest !== seen && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const view: StorageBreakdownState =
    state.status === "ready" || state.status === "refreshing"
      ? state.value.kind === "measured"
        ? {
            kind: "measured",
            totalBytes: state.value.report.totalBytes,
            measuredAt: state.value.report.measuredAt,
            sections: state.value.report.sections,
          }
        : { kind: "unavailable", message: state.value.message }
      : state.status === "failed"
        ? { kind: "unavailable", message: state.failure.message }
        : { kind: "loading" }
  return (
    <>
      {" "}
      <StorageBreakdown
        key={computerId}
        label="Storage"
        state={view}
        refreshing={refreshing}
        onRefresh={() => {
          setSeen(latest)
          refresh.execute({ version: 1, computerId })
        }}
      />
      {refreshFailed !== undefined ? (
        <div role="alert">
          <Text size="caption" tone="subtle">
            {refreshFailed}
          </Text>
        </div>
      ) : null}
    </>
  )
}
