import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  ConnectionNotice,
  LeadDisconnectDialog,
  type LeadTakeOverMode,
} from "@outer/ui-react"
import { useState } from "react"
import {
  ComputerContinuityResource,
  ComputersPairingAction,
  OuterComputersResource,
} from "#internal/computers"
import type { ComputersRecord } from "#internal/computers-contract"

function OuterLeadDisconnectWatcher({
  record,
}: {
  readonly record: ComputersRecord
}) {
  const continuity = useResource(ComputerContinuityResource, {})
  const pairing = useAction(ComputersPairingAction)
  const [dismissedAt, setDismissedAt] = useState<string>()
  const [seenOutcome, setSeenOutcome] = useState<unknown>(pairing.state.latest)
  const [activeSince, setActiveSince] = useState<string>()

  const live =
    continuity.status === "ready" || continuity.status === "refreshing"
      ? continuity.value
      : null
  const connection = live?.connection
  const disconnected =
    connection !== undefined &&
    connection.state === "away" &&
    connection.canTakeOver === true
  const busy =
    activeSince !== undefined &&
    (pairing.state.active.length > 0 || pairing.state.queued.length > 0)
  const open = (disconnected && dismissedAt !== connection.since) || busy

  if (!disconnected && !busy) return null

  const self = record.computers.find((computer) => !computer.removable)
  const thisComputerName = self?.name
  const leadId =
    connection?.lead ??
    connection?.term?.lead ??
    record.lead?.order.find((id) => id !== self?.id)
  const leadName =
    leadId === undefined
      ? undefined
      : record.computers.find((computer) => computer.id === leadId)?.name

  if (disconnected && !open) {
    return (
      <ConnectionNotice
        title="Reconnecting to lead"
        detail={
          leadName === undefined
            ? "Waiting for lead computer…"
            : `Waiting for ${leadName}…`
        }
        retryLabel="Take over"
        onRetry={() => setDismissedAt(undefined)}
        testId="outer-lead-disconnect-notice"
      />
    )
  }

  const latest = pairing.state.latest
  const error =
    activeSince === connection?.since &&
    latest !== seenOutcome &&
    latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined

  const statusDetail =
    (live?.offline.length ?? 0) > 0
      ? "Keeping offline access active while waiting for the lead to reconnect, or you can take over now."
      : "Waiting for the lead to reconnect automatically, or you can take over now."

  const takeOver = (mode: LeadTakeOverMode) => {
    setSeenOutcome(latest)
    setActiveSince(connection?.since)
    pairing.execute({
      version: 1,
      command: { _tag: "lead-take-over", mode },
    })
  }

  return (
    <LeadDisconnectDialog
      open={open}
      {...(leadName === undefined ? {} : { leadName })}
      {...(thisComputerName === undefined ? {} : { thisComputerName })}
      {...(connection?.autoTakeOverAt === undefined
        ? {}
        : { autoTakeOverAt: connection.autoTakeOverAt })}
      statusDetail={statusDetail}
      canTakeOver={connection?.canTakeOver === true}
      busy={busy}
      {...(error === undefined ? {} : { error })}
      onTakeOver={takeOver}
      onDismiss={() => {
        if (connection !== undefined) setDismissedAt(connection.since)
      }}
    />
  )
}

export function OuterLeadDisconnectNotice() {
  const resource = useResource(OuterComputersResource, {
    version: 1,
    overviewOnly: true,
  })
  const record =
    resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined
  if (record === undefined || record.computers.length < 2) return null
  return <OuterLeadDisconnectWatcher record={record} />
}
