import type {
  ComputerOfflineChoice,
  ComputerOfflineView,
} from "@outer/gate/contracts/computer-lead"
import type { ComputerContinuity } from "@outer/gate/contracts/computer-pairing"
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

export const syncStamp = (when: number | string) =>
  new Date(when).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
const ms = (value: number) => `${Math.round(value)} ms`
export const connectionParts = (items: ReadonlyArray<string | undefined>) =>
  items.filter((item) => item !== undefined).join(" · ")

const offerLabel = (offer: string) => {
  switch (offer) {
    case "content":
      return "Files"
    case "places":
      return "Places"
    case "history":
      return "History"
    case "services":
      return "Services"
    default:
      return "Connection"
  }
}

export function channelSummary(channel: ComputerChannel) {
  const timing = connectionParts([
    channel.rttMs === undefined ? undefined : `${ms(channel.rttMs)} round trip`,
    channel.jitterMs === undefined
      ? undefined
      : `${ms(channel.jitterMs)} jitter`,
    channel.goodputBps === undefined
      ? undefined
      : `${transferSize(channel.goodputBps)}/s delivered`,
    channel.candidate === undefined
      ? undefined
      : `Checking route · ${routeLabel(channel.candidate)}`,
  ])
  return {
    timing: timing || "Measuring this connection",
    title: connectionParts([offerLabel(channel.offer), channel.traffic]),
    transfer: connectionParts([
      `${transferSize(channel.sent)} sent`,
      `${transferSize(channel.received)} received`,
      channel.acknowledged === undefined
        ? undefined
        : `${transferSize(channel.acknowledged)} acknowledged`,
      channel.retransmitted === undefined
        ? undefined
        : `${transferSize(channel.retransmitted)} resent`,
    ]),
    recovery: connectionParts([
      channel.latencyMs === null ? undefined : `${ms(channel.latencyMs)} setup`,
      channel.queueMs === undefined
        ? undefined
        : `${ms(channel.queueMs)} queue delay`,
      channel.stalls === undefined ? undefined : `${channel.stalls} stalls`,
      `${channel.resumes} resumes`,
      channel.generation === undefined
        ? undefined
        : `Route generation ${channel.generation}`,
    ]),
  }
}
export const routeReason = (reason: string) => {
  if (reason === "Connected through the lead")
    return "Connected through the host"
  if (reason === "Direct route unavailable, using the lead")
    return "Direct route unavailable. Using the host."
  return reason
}

export function peerPaths(connection: LeadConnectionView, peerId: string) {
  const channels = connection.channels?.filter((c) => c.peer === peerId) ?? []
  const decisions =
    connection.routeDecisions
      ?.filter((d) => d.peer === peerId)
      .sort((a, b) => b.at - a.at)
      .slice(0, 32) ?? []
  const latest = decisions[0]
  const detail = channelDetailOf(connection, peerId)
  return { channels, decisions, latest, detail }
}
export const grantState = (grant: ComputerOfflineView) => {
  switch (grant.state) {
    case "active":
      return grant.expiresAt === null
        ? "Active"
        : `Until ${syncStamp(grant.expiresAt)}`
    case "withdrawn":
      return "Withdrawn"
    case "expired":
      return "Expired"
    default:
      return "Waiting for host"
  }
}

export function offlineAccess(
  live: ComputerContinuity,
  choices: readonly ComputerOfflineChoice[],
  selfId: string,
  peerId: string,
  space?: string,
) {
  const offered = live.offline.filter(
    (g) => g.host === selfId && g.peer === peerId,
  )
  const granted = live.offline.filter(
    (g) => g.host === peerId && g.peer === selfId && g.state !== "withdrawn",
  )
  const options = choices.filter(
    (item) => item.folders.length + item.places.length > 0,
  )
  const connected =
    (live.connection.state === "leading" &&
      live.connection.provisionalUntil === undefined) ||
    (live.connection.state === "following" && live.connection.caughtUp)
  const choice = options.find((s) => s.spaceId === space) ?? options[0]
  const existing = offered.find((g) => g.spaceId === choice?.spaceId)
  const active = offered.filter((g) => g.state !== "withdrawn")
  const spaceName = (id: string) =>
    choices.find((c) => c.spaceId === id)?.name ?? "Previously shared Space"

  return { options, granted, connected, choice, existing, active, spaceName }
}

export function taskSyncSummary(
  task: ComputerContinuity["task"],
  connection: LeadConnectionView | undefined,
) {
  const sync =
    task === undefined || connection === undefined
      ? undefined
      : task.waiting > 0
        ? `${connection.state === "following" && connection.caughtUp && !connection.blocked ? "Syncing" : "Saved on this computer"} · ${changesWaiting(task.waiting)}`
        : connection.state === "following" && !connection.caughtUp
          ? "Receiving updates from the host"
          : connection.state === "leading" || connection.state === "following"
            ? "No Task changes waiting to sync"
            : "Host unreachable · Showing the copy saved here"
  return sync
}
