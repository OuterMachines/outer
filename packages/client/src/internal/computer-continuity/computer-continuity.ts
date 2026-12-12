import type { LeadConnectionView } from "@outer/gate/contracts/lead-connection"

export const transferSize = (bytes: number) => {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MiB`
  return `${(bytes / 1073741824).toFixed(1)} GiB`
}

export type ComputerChannel = NonNullable<
  LeadConnectionView["channels"]
>[number]

export const routeLabel = (route: string) => {
  switch (route) {
    case "lead":
    case "relay":
      return "Via host"
    case "local":
      return "Direct over LAN"
    case "tailscale":
    case "tailnet":
      return "Direct over Tailscale"
    case "incoming":
      return "Direct · Path unknown"
    default:
      return "Direct"
  }
}

export const channelLabel = (
  channel: ComputerChannel,
  connection: LeadConnectionView,
) => {
  if (channel.transport === "reconnecting") return "Reconnecting"
  if (channel.transport === "relay")
    return connection.lead === channel.peer || connection.state === "leading"
      ? "Host connection"
      : "Via host"
  return routeLabel(channel.route)
}

export const channelDetailOf = (
  connection: LeadConnectionView | undefined,
  peer: string,
) => {
  if (!connection) return undefined
  const paths = new Set<string>()
  let sent = 0
  let received = 0
  for (const channel of connection.channels ?? []) {
    if (channel.peer !== peer) continue
    sent += channel.sent
    received += channel.received
    paths.add(channelLabel(channel, connection))
  }
  if (!paths.size) return undefined
  return `${[...paths].join(", ")} · ${transferSize(sent)} sent · ${transferSize(received)} received`
}

export const hostStatus = (connection: LeadConnectionView) => {
  switch (connection.state) {
    case "leading":
      return connection.provisionalUntil ? "Hosting temporarily" : "Hosting"
    case "following":
      return connection.caughtUp ? "Connected" : "Catching up"
    case "connecting":
      return "Connecting"
    case "undecided":
      return "Finding host"
    default:
      return "Host unreachable"
  }
}

export const changesWaiting = (total: number) =>
  `${total} ${total === 1 ? "change" : "changes"} waiting to sync`

export const hostSummary = (connection: LeadConnectionView) => {
  const total =
    (connection.waitingRecords ?? 0) + (connection.waitingWrites ?? 0)
  if (connection.blocked) return "Sync paused"
  if (total > 0) return changesWaiting(total)
  if (connection.state === "away" || connection.state === "undecided")
    return "Changes are saved on this computer until it reconnects."
  if (connection.state === "following" && !connection.caughtUp)
    return "Receiving updates from the host."
  return connection.waitingWrites === undefined
    ? undefined
    : "No changes waiting to sync"
}
