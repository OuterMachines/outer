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
  channelSummary,
  peerPaths,
  syncStamp as stamp,
  connectionParts as parts,
  grantState,
  offlineAccess,
  routeReason,
  channelLabel,
  type ComputerChannel,
  hostStatus,
  hostSummary,
  routeLabel,
  transferSize,
} from "#internal/computer-continuity"

const time = (when: number) => new Date(when).toLocaleTimeString()

const ChannelRow = ({
  channel,
  connection,
}: {
  readonly channel: ComputerChannel
  readonly connection: LeadConnectionView
}) => {
  const [expanded, setExpanded] = useState(false)
  const { timing, title, transfer, recovery } = channelSummary(channel)
  return (
    <>
      <SettingsRow
        title={title}
        description={timing}
        wrapDescription
        disclosure={{ open: expanded, onOpenChange: setExpanded }}
        control={{ kind: "value", value: channelLabel(channel, connection) }}
      />
      {expanded ? (
        <>
          <SettingsRow
            title="Transfer"
            description={transfer}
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
            description={recovery}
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

const PeerPaths = ({
  peer,
  connection,
}: {
  readonly peer: ComputerRecord
  readonly connection: LeadConnectionView
}) => {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const { channels, decisions, latest, detail } = peerPaths(connection, peer.id)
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
  const { options, granted, connected, choice, existing, active, spaceName } =
    offlineAccess(live, record.offlineChoices ?? [], self.id, peer.id, space)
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
