import { useAction, useResource } from "@outer/constellation/react-dom"
import type {
  ComputerSetupPlugin,
  ComputerSetupRow,
} from "@outer/gate/contracts/computer-setup"
import {
  Button,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsRow,
  SettingsSkeleton,
  Stack,
  Text,
  TextInput,
} from "@outer/ui-react"
import { Effect, Redacted } from "effect"
import { useState } from "react"

import {
  ComputerSetupChangeAction,
  ComputerSetupPasswordAction,
  OuterComputerSetupResource,
} from "#computer-setup-data"
import { NetworkOptionsResource } from "#network-options-data"

const GIGABYTE = 1_000_000_000
const MEGABYTE = 1_000_000

const sizeLabel = (bytes: number | undefined) =>
  bytes === undefined
    ? undefined
    : bytes >= GIGABYTE
      ? `About ${(bytes / GIGABYTE).toFixed(1)} GB`
      : `About ${Math.round(bytes / MEGABYTE)} MB`

const percent = (row: ComputerSetupRow) => {
  const download = row.download
  if (download === undefined) return undefined
  return download.expectedBytes === null || download.expectedBytes === 0
    ? undefined
    : Math.min(
        99,
        Math.round((download.receivedBytes * 100) / download.expectedBytes),
      )
}

const settingUpLabel = (row: ComputerSetupRow) => {
  if (row.stage === "download") {
    const done = percent(row)
    const activity = row.message === undefined ? "Downloading" : "Setting up"
    return done === undefined ? activity : `${activity} ${done}%`
  }
  return row.stage === "administrator" ? "Installing" : "Setting up"
}

const statusLabel = (row: ComputerSetupRow) => {
  if (row.state === "not_supported") return "Not supported"
  if (!row.wanted && row.state === "not_set_up") return "Not set up"
  if (!row.online) return "Offline"
  if (!row.reported || row.state === "not_set_up")
    return "Waiting for this computer"
  const labels = {
    not_set_up: "Not set up",
    setting_up: settingUpLabel(row),
    needs_you: "Needs you",
    ready: row.updateAvailable === true ? "Update available" : "Ready",
    failed: "Failed",
    not_supported: "Not supported",
  } satisfies Readonly<Record<ComputerSetupRow["state"], string>>
  return labels[row.state]
}

const descriptionOf = (row: ComputerSetupRow) =>
  !row.online && row.wanted && row.state !== "not_supported"
    ? row.state === "ready"
      ? "Updates when it is back."
      : "Sets this up when it is back."
    : row.message

const offersRetry = (row: ComputerSetupRow) =>
  row.reported &&
  (row.state === "failed" ||
    row.updateAvailable === true ||
    row.state === "needs_you")

const hasNoButtons = (row: ComputerSetupRow) =>
  row.state === "not_supported" && !offersRetry(row)

const StatusLabel = ({ row }: { readonly row: ComputerSetupRow }) => (
  <Text size="caption" tone="subtle">
    {statusLabel(row)}
  </Text>
)

const PasswordRow = ({
  pluginId,
  row,
}: {
  readonly pluginId: string
  readonly row: ComputerSetupRow
}) => {
  const action = useAction(ComputerSetupPasswordAction)
  const [password, setPassword] = useState("")
  const submitting =
    action.state.active.length > 0 || action.state.queued.length > 0
  const latest = action.state.latest
  const submit = () => {
    if (password === "" || submitting) return
    action.execute({
      version: 1,
      pluginId,
      computerId: row.computerId,
      password: Redacted.make(password),
    })
    setPassword("")
  }
  return (
    <TextInput
      presentation="settings-page"
      label={`Administrator password for ${row.name}`}
      description={
        row.administrator?.passwordRefused === true
          ? "That password was not accepted."
          : latest._tag === "expected-failure"
            ? latest.presentation.label
            : "It is used once for what is waiting on it and never kept."
      }
      value={password}
      secret
      disabled={submitting}
      onValueChange={setPassword}
      onEnter={submit}
      trailingControl={
        <Button
          size="settings"
          variant="solid"
          disabled={password === ""}
          loading={submitting}
          onPress={submit}
        >
          Submit
        </Button>
      }
    />
  )
}

const CommandRow = ({
  computer,
  command,
}: {
  readonly computer: string
  readonly command: string
}) => {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    Effect.runFork(
      Effect.tryPromise(() => navigator.clipboard.writeText(command)).pipe(
        Effect.andThen(Effect.sync(() => setCopied(true))),
        Effect.ignore,
      ),
    )
  return (
    <SettingsRow
      variant="page"
      title={`Run this as root on ${computer}`}
      description={command}
      wrapDescription
      control={{
        kind: "custom",
        node: (
          <Button
            size="settings"
            variant="native"
            label="Copy the setup command"
            onPress={copy}
          >
            {copied ? "Copied" : "Copy command"}
          </Button>
        ),
      }}
    />
  )
}

const linkHost = (link: string) =>
  URL.canParse(link) ? new URL(link).host : link

const openLink = (url: string) => {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}

const RowControls = ({
  pluginId,
  row,
  link,
}: {
  readonly pluginId: string
  readonly row: ComputerSetupRow
  readonly link?: string | undefined
}) => {
  const change = useAction(ComputerSetupChangeAction)
  const busy = change.state.active.length > 0 || change.state.queued.length > 0
  const send = (action: "install" | "remove" | "retry") =>
    change.execute({
      version: 1,
      pluginId,
      change: { action, computerId: row.computerId },
    })
  return (
    <Stack direction="row" gap="normal" align="center">
      {!row.wanted && row.state !== "not_supported" ? (
        <Button
          size="settings"
          variant="solid"
          disabled={busy}
          onPress={() => send("install")}
        >
          Add
        </Button>
      ) : null}
      {row.state === "needs_you" && link !== undefined ? (
        <Button size="settings" variant="native" onPress={() => openLink(link)}>
          {`Continue at ${linkHost(link)}`}
        </Button>
      ) : offersRetry(row) ? (
        <Button
          size="settings"
          variant="native"
          disabled={busy}
          onPress={() => send("retry")}
        >
          {row.state === "failed"
            ? "Retry"
            : row.state === "needs_you"
              ? "Check again"
              : "Update"}
        </Button>
      ) : null}
      {row.wanted && row.state !== "not_supported" ? (
        <Button
          size="settings"
          variant="native"
          disabled={busy}
          onPress={() => send("remove")}
        >
          Remove
        </Button>
      ) : null}
    </Stack>
  )
}

const useNetworkOptions = (computerId: string) => {
  const state = useResource(NetworkOptionsResource, { version: 1, computerId })
  return (state.status === "ready" || state.status === "refreshing") &&
    state.value.kind === "view"
    ? state.value.view.options
    : []
}

const LinkedRowControls = ({
  pluginId,
  row,
}: {
  readonly pluginId: string
  readonly row: ComputerSetupRow
}) => {
  const link = useNetworkOptions(row.computerId).find(
    (option) => option.optionId === pluginId,
  )?.link
  return <RowControls pluginId={pluginId} row={row} link={link ?? undefined} />
}

const ComputerRow = ({
  pluginId,
  title,
  row,
}: {
  readonly pluginId: string
  readonly title: string
  readonly row: ComputerSetupRow
}) => (
  <>
    <SettingsRow
      variant="page"
      title={title}
      description={descriptionOf(row)}
      wrapDescription={row.state === "failed" || row.state === "needs_you"}
      actions={hasNoButtons(row) ? undefined : <StatusLabel row={row} />}
      control={{
        kind: "custom",
        node: hasNoButtons(row) ? (
          <StatusLabel row={row} />
        ) : row.state === "needs_you" && row.administrator === undefined ? (
          <LinkedRowControls pluginId={pluginId} row={row} />
        ) : (
          <RowControls pluginId={pluginId} row={row} />
        ),
      }}
    />
    {row.state === "needs_you" &&
    row.administrator?.canEnterPassword === true ? (
      <PasswordRow pluginId={pluginId} row={row} />
    ) : row.state === "needs_you" && row.administrator !== undefined ? (
      <CommandRow computer={row.name} command={row.administrator.command} />
    ) : null}
  </>
)

const useOverview = () => {
  const state = useResource(OuterComputerSetupResource, { version: 1 })
  return state.status === "ready" || state.status === "refreshing"
    ? state.value
    : undefined
}

const ComputerSetupPluginSkeleton = () => (
  <SettingsSkeleton label="Loading computers">
    <SettingsGroupSkeleton
      rows={[
        { control: "switch" },
        { control: "button" },
        { control: "button" },
      ]}
    />
  </SettingsSkeleton>
)

const ComputerSetupPluginGroup = ({
  pluginId,
}: {
  readonly pluginId: string
}) => {
  const change = useAction(ComputerSetupChangeAction)
  const plugin: ComputerSetupPlugin | undefined = useOverview()?.plugins.find(
    (candidate) => candidate.pluginId === pluginId,
  )
  if (plugin === undefined) return null
  const latest = change.state.latest
  return (
    <SettingsGroup label="Computers" variant="page">
      <SettingsRow
        variant="page"
        title="Set up on new computers"
        description={[plugin.summary, sizeLabel(plugin.bytes)]
          .filter((part) => part !== undefined)
          .join(" ")}
        wrapDescription
        control={{
          kind: "switch",
          checked: plugin.everyComputer,
          onChange: (checked) =>
            change.execute({
              version: 1,
              pluginId,
              change: {
                action: checked ? "every_computer" : "only_chosen",
              },
            }),
        }}
      />
      {plugin.computers.map((row) => (
        <ComputerRow
          key={row.computerId}
          pluginId={pluginId}
          title={row.name}
          row={row}
        />
      ))}
      {latest._tag === "expected-failure" ? (
        <p role="alert">{latest.presentation.label}</p>
      ) : null}
    </SettingsGroup>
  )
}

export const ComputerSetupPluginSection = ({
  pluginId,
}: {
  readonly pluginId: string
}) => {
  const overview = useResource(OuterComputerSetupResource, { version: 1 })
  return overview.status === "pending" ? (
    <ComputerSetupPluginSkeleton />
  ) : (
    <ComputerSetupPluginGroup pluginId={pluginId} />
  )
}

const ComputerPluginRows = ({
  computerId,
  label,
  omitted,
}: {
  readonly computerId: string
  readonly label: string
  readonly omitted: ReadonlySet<string>
}) => {
  const overview = useOverview()
  const rows = (overview?.plugins ?? []).flatMap((plugin) => {
    if (omitted.has(plugin.pluginId)) return []
    const row = plugin.computers.find(
      (candidate) => candidate.computerId === computerId,
    )
    return row === undefined ? [] : [{ plugin, row }]
  })
  if (rows.length === 0) return null
  return (
    <SettingsGroup label={label} variant="page">
      {rows.map(({ plugin, row }) => (
        <ComputerRow
          key={plugin.pluginId}
          pluginId={plugin.pluginId}
          title={plugin.displayName}
          row={row}
        />
      ))}
    </SettingsGroup>
  )
}

const NONE_OMITTED: ReadonlySet<string> = new Set()

const PluginRowsBesideNetwork = ({
  computerId,
  label,
}: {
  readonly computerId: string
  readonly label: string
}) => {
  const options = useNetworkOptions(computerId)
  return (
    <ComputerPluginRows
      computerId={computerId}
      label={label}
      omitted={new Set(options.map((option) => option.optionId))}
    />
  )
}

export const ComputerSetupComputerSection = ({
  computerId,
  label = "Plugins on this computer",
  besideNetworkOptions = false,
}: {
  readonly computerId: string
  readonly label?: string
  readonly besideNetworkOptions?: boolean
}) =>
  besideNetworkOptions ? (
    <PluginRowsBesideNetwork computerId={computerId} label={label} />
  ) : (
    <ComputerPluginRows
      computerId={computerId}
      label={label}
      omitted={NONE_OMITTED}
    />
  )

export const ComputerSetupPairedSection = ({
  computerId,
  name,
}: {
  readonly computerId: string
  readonly name: string
}) => {
  const known = useOverview()?.plugins.some((plugin) =>
    plugin.computers.some((row) => row.computerId === computerId),
  )
  return known === true ? (
    <ComputerSetupComputerSection
      computerId={computerId}
      label={`Setting up ${name}`}
    />
  ) : (
    <Text size="caption" tone="subtle">
      {name} starts setting up your plugins once it has synced.
    </Text>
  )
}
