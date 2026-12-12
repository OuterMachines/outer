import { useState } from "react"
import {
  Button,
  SettingsGroup,
  SettingsPicker,
  SettingsRow,
} from "@outer/ui-react"
import type {
  ComputerOfflineChoice,
  ComputerOfflineInput,
  ComputerOfflineView,
} from "@outer/gate/contracts/computer-lead"
import type { ComputerContinuity } from "@outer/gate/contracts/computer-pairing"
import type { LeadConnectionView } from "@outer/gate/contracts/lead-connection"
import type {
  ComputerRecord,
  ComputersRecord,
} from "#internal/computers-contract"
import {
  channelDetailOf,
  channelLabel,
  type ComputerChannel,
  hostStatus,
  hostSummary,
  routeLabel,
  transferSize,
} from "#internal/computer-continuity"

const stamp = (when: number | string) =>
  new Date(when).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
const time = (when: number) => new Date(when).toLocaleTimeString()
const ms = (value: number) => `${Math.round(value)} ms`
const parts = (items: ReadonlyArray<string | undefined>) =>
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

const ChannelRow = ({
  channel,
  connection,
}: {
  readonly channel: ComputerChannel
  readonly connection: LeadConnectionView
}) => {
  const [expanded, setExpanded] = useState(false)
  const timing = parts([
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
  return (
    <>
      <SettingsRow
        title={parts([offerLabel(channel.offer), channel.traffic])}
        description={timing || "Measuring this connection"}
        wrapDescription
        disclosure={{ open: expanded, onOpenChange: setExpanded }}
        control={{ kind: "value", value: channelLabel(channel, connection) }}
      />
      {expanded ? (
        <>
          <SettingsRow
            title="Transfer"
            description={parts([
              `${transferSize(channel.sent)} sent`,
              `${transferSize(channel.received)} received`,
              channel.acknowledged === undefined
                ? undefined
                : `${transferSize(channel.acknowledged)} acknowledged`,
              channel.retransmitted === undefined
                ? undefined
                : `${transferSize(channel.retransmitted)} resent`,
            ])}
            wrapDescription
            control={{
              kind: "value",
              value:
                channel.queuedBytes === undefined
                  ? ""
                  : `${transferSize(channel.queuedBytes)} queued`,
            }}
          />
          <SettingsRow
            title="Recovery"
            description={parts([
              channel.latencyMs === null
                ? undefined
                : `${ms(channel.latencyMs)} setup`,
              channel.queueMs === undefined
                ? undefined
                : `${ms(channel.queueMs)} queue delay`,
              channel.stalls === undefined
                ? undefined
                : `${channel.stalls} stalls`,
              `${channel.resumes} resumes`,
              channel.generation === undefined
                ? undefined
                : `Route generation ${channel.generation}`,
            ])}
            wrapDescription
            control={{
              kind: "value",
              value:
                channel.channel === undefined
                  ? ""
                  : `Channel …${channel.channel.slice(-6)}`,
            }}
          />
        </>
      ) : null}
    </>
  )
}

const routeReason = (reason: string) => {
  if (reason === "Connected through the lead")
    return "Connected through the host"
  if (reason === "Direct route unavailable, using the lead")
    return "Direct route unavailable. Using the host."
  return reason
}

const PeerPaths = ({
  peer,
  connection,
}: {
  readonly peer: ComputerRecord
  readonly connection: LeadConnectionView
}) => {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const channels = connection.channels?.filter((c) => c.peer === peer.id) ?? []
  const decisions =
    connection.routeDecisions
      ?.filter((d) => d.peer === peer.id)
      .toSorted((a, b) => b.at - a.at)
      .slice(0, 32) ?? []
  const latest = decisions[0]
  const detail = channelDetailOf(connection, peer.id)
  const hasDetails = channels.length > 0 || latest !== undefined
  return (
    <>
      <SettingsRow
        title={peer.name}
        description={
          detail ?? (latest ? routeReason(latest.reason) : "No recent traffic")
        }
        wrapDescription
        {...(hasDetails ? { disclosure: { open, onOpenChange: setOpen } } : {})}
        control={{
          kind: "value",
          value:
            channels.length === 0
              ? "Idle"
              : `${channels.length} ${channels.length === 1 ? "channel" : "channels"}`,
        }}
      />
      {open && hasDetails ? (
        <>
          {channels.map((channel) => (
            <ChannelRow
              channel={channel}
              key={channel.channel ?? channel.offer}
              connection={connection}
            />
          ))}
          {latest ? (
            <>
              <SettingsRow
                title="Recent routes"
                description={history ? undefined : routeReason(latest.reason)}
                wrapDescription
                disclosure={{ open: history, onOpenChange: setHistory }}
                control={{ kind: "value", value: time(latest.at) }}
              />
              {history
                ? decisions.map((d) => (
                    <SettingsRow
                      key={`${d.at}:${d.route}:${d.reason}`}
                      title={routeLabel(d.route)}
                      description={routeReason(d.reason)}
                      wrapDescription
                      control={{ kind: "value", value: time(d.at) }}
                    />
                  ))
                : null}
            </>
          ) : null}
        </>
      ) : null}
    </>
  )
}

type Change = {
  readonly busy: boolean
  readonly save: (access: ComputerOfflineInput) => void
}

const toggle = (current: readonly string[], id: string, enabled: boolean) =>
  enabled ? [...current, id] : current.filter((held) => held !== id)

const grantState = (grant: ComputerOfflineView) => {
  switch (grant.state) {
    case "active":
      return grant.expiresAt === null
        ? "Active"
        : `Until ${stamp(grant.expiresAt)}`
    case "withdrawn":
      return "Withdrawn"
    case "expired":
      return "Expired"
    default:
      return "Waiting for host"
  }
}

const GrantEditor = ({
  choice,
  existing,
  peer,
  busy,
  save,
  connected,
}: Change & {
  readonly choice: ComputerOfflineChoice
  readonly existing: ComputerOfflineView | undefined
  readonly peer: ComputerRecord
  readonly connected: boolean
}) => {
  const approved = existing !== undefined && existing.state !== "withdrawn"
  const [folders, setFolders] = useState<readonly string[]>(() =>
    choice.folders
      .filter((f) => approved && existing.folderIds.includes(f.id))
      .map((f) => f.id),
  )
  const [places, setPlaces] = useState<readonly string[]>(() =>
    choice.places
      .filter((p) => approved && existing.placeIds.includes(p.id))
      .map((p) => p.id),
  )
  const disabled = busy || !connected
  const change = (enabled: boolean) =>
    save({
      peer: peer.id,
      spaceId: choice.spaceId,
      enabled,
      folderIds: enabled ? folders : [],
      placeIds: enabled ? places : [],
    })
  const same =
    approved &&
    existing.state !== "expired" &&
    existing.folderIds.length === folders.length &&
    existing.placeIds.length === places.length &&
    folders.every((id) => existing.folderIds.includes(id)) &&
    places.every((id) => existing.placeIds.includes(id))
  return (
    <>
      {choice.folders.map((folder) => (
        <SettingsRow
          key={folder.id}
          title={folder.name}
          description="Read authorized Folder versions"
          control={{
            kind: "checkbox",
            checked: folders.includes(folder.id),
            disabled:
              disabled ||
              (!folders.includes(folder.id) && folders.length >= 64),
            onChange: (checked) =>
              setFolders(toggle(folders, folder.id, checked)),
          }}
        />
      ))}
      {choice.places.map((place) => (
        <SettingsRow
          key={place.id}
          title={place.name}
          description="Run sandboxed work in this Place"
          control={{
            kind: "checkbox",
            checked: places.includes(place.id),
            disabled:
              disabled || (!places.includes(place.id) && places.length >= 32),
            onChange: (checked) => setPlaces(toggle(places, place.id, checked)),
          }}
        />
      ))}
      <SettingsRow
        title={approved ? grantState(existing) : "Access off"}
        wrapDescription
        description={
          !connected
            ? "Reconnect to the host to grant or edit access."
            : `Allow ${peer.name} to use only these resources in ${choice.name} while the host is unreachable.`
        }
        actions={
          approved ? (
            <Button
              variant="ghost"
              size="settings"
              disabled={busy}
              onPress={() => change(false)}
            >
              Withdraw
            </Button>
          ) : undefined
        }
        control={{
          kind: "custom",
          node: (
            <Button
              variant="native"
              size="settings"
              disabled={
                disabled || same || folders.length + places.length === 0
              }
              onPress={() => change(true)}
            >
              {approved ? "Save access" : "Allow access"}
            </Button>
          ),
        }}
      />
    </>
  )
}

const OfflineAccess = ({
  peer,
  self,
  record,
  live,
  failure,
  ...change
}: Change & {
  readonly peer: ComputerRecord
  readonly self: ComputerRecord
  readonly record: ComputersRecord
  readonly live: ComputerContinuity
  readonly failure: string | undefined
}) => {
  const [edit, setEdit] = useState(false)
  const [space, setSpace] = useState<string>()
  const choices = record.offlineChoices ?? []
  const offered = live.offline.filter(
    (g) => g.host === self.id && g.peer === peer.id,
  )
  const granted = live.offline.filter(
    (g) => g.host === peer.id && g.peer === self.id && g.state !== "withdrawn",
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
  if (options.length === 0 && active.length === 0 && granted.length === 0)
    return null
  return (
    <SettingsGroup
      label="Offline access"
      variant="page"
      alert={failure}
      note="Access lasts up to eight hours and renews hourly while connected. A disconnected computer may keep access until it learns of a withdrawal or the authorization expires."
    >
      {granted.map((g) => (
        <SettingsRow
          key={g.spaceId}
          title={`From ${peer.name}`}
          description={spaceName(g.spaceId)}
          control={{ kind: "value", value: grantState(g) }}
        />
      ))}
      {active.map((g) => {
        const editable = options.some((o) => o.spaceId === g.spaceId)
        return (
          <SettingsRow
            key={`to-${g.spaceId}`}
            title={spaceName(g.spaceId)}
            description={`Shared with ${peer.name} · ${grantState(g)}`}
            wrapDescription
            control={{
              kind: "custom",
              node: editable ? (
                <Button
                  variant="native"
                  size="settings"
                  disabled={change.busy}
                  onPress={() => {
                    setEdit(true)
                    setSpace(g.spaceId)
                  }}
                >
                  Edit
                </Button>
              ) : (
                <Button
                  variant="native"
                  size="settings"
                  disabled={change.busy}
                  onPress={() =>
                    change.save({
                      peer: peer.id,
                      spaceId: g.spaceId,
                      enabled: false,
                      folderIds: [],
                      placeIds: [],
                    })
                  }
                >
                  Withdraw
                </Button>
              ),
            }}
          />
        )
      })}
      {choice ? (
        <>
          <SettingsRow
            title={`Share from ${self.name}`}
            description={`Choose which Folders and sandboxed Places ${peer.name} can use offline.`}
            wrapDescription
            disclosure={{ open: edit, onOpenChange: setEdit }}
            control={{
              kind: "value",
              value:
                active.length === 0
                  ? "Off"
                  : `${active.length} ${active.length === 1 ? "Space" : "Spaces"}`,
            }}
          />
          {edit ? (
            <>
              <SettingsPicker
                label="Space"
                options={options.map((s) => ({
                  label: s.name,
                  value: s.spaceId,
                }))}
                value={choice.spaceId}
                disabled={change.busy}
                onChange={setSpace}
              />
              <GrantEditor
                key={JSON.stringify([
                  choice.spaceId,
                  existing?.state,
                  existing?.folderIds,
                  existing?.placeIds,
                  choice.folders,
                  choice.places,
                ])}
                {...change}
                connected={connected}
                peer={peer}
                choice={choice}
                existing={existing}
              />
            </>
          ) : null}
        </>
      ) : null}
    </SettingsGroup>
  )
}

export const ComputerContinuitySection = ({
  computer,
  record,
  live,
  failure,
  ...change
}: Change & {
  readonly computer: ComputerRecord | undefined
  readonly record: ComputersRecord
  readonly live: ComputerContinuity
  readonly failure: string | undefined
}) => {
  const self = record.computers.find((c) => !c.removable)
  if (!self || record.computers.length < 2) return null
  const connection = live.connection
  const peers = computer?.removable
    ? [computer]
    : record.computers.filter((c) => c.removable)
  const host = record.computers.find((c) => c.id === connection.lead)
  return (
    <>
      <SettingsGroup variant="page" label="Connections">
        <SettingsRow
          title={host ? `Host · ${host.name}` : "Host"}
          description={parts([
            hostSummary(connection),
            connection.lastSyncedAt === undefined ||
            connection.state === "leading"
              ? undefined
              : `Last sync ${stamp(connection.lastSyncedAt)}`,
          ])}
          wrapDescription
          control={{ kind: "value", value: hostStatus(connection) }}
        />
        {peers.map((peer) => (
          <PeerPaths key={peer.id} peer={peer} connection={connection} />
        ))}
      </SettingsGroup>
      {computer?.removable ? (
        <OfflineAccess
          key={computer.id}
          {...change}
          self={self}
          peer={computer}
          record={record}
          live={live}
          failure={failure}
        />
      ) : null}
    </>
  )
}
