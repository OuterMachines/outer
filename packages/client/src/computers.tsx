import { compareReleaseVersions } from "@outer/gate/contracts/computer-pairing"
import { managedSummaryDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedControl, useManagedPolicySummary } from "#managed-control"
import type { ResourceState } from "@outer/constellation"
import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Button,
  ConnectDeviceDialog,
  Icon,
  IconButton,
  OuterThemeRegion,
  OuterUpdatesProgressButton,
  ProgressBar,
  RowOrder,
  SectionSidebar,
  SettingsControlSkeleton,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsPicker,
  SettingsRow,
  type SettingsRowControl,
  SettingsSkeleton,
  StatusBadge,
  StorageBreakdownSkeleton,
} from "@outer/ui-react"
import { useState } from "react"
import { computerExchangeSummaryOf } from "#internal/computer-exchange"
import {
  computerOuterApartActionOf,
  computerOuterApartMarkOf,
  computersApartSentence,
} from "#internal/computer-outer-apart"
import { computerReadinessSummaryOf } from "#internal/computer-readiness"

import { OuterComputerSetupResource } from "#computer-setup-data"
import {
  ComputerSetupComputerSection,
  ComputerSetupPairedSection,
} from "#computer-setup-section"
import { ComputerStorageSection } from "#computer-storage-section"
import { ComputerContinuitySection } from "#computer-continuity-section"
import { channelDetailOf } from "#internal/computer-continuity"
import { NetworkOptionsResource } from "#network-options-data"
import {
  NetworkOptionsSection,
  highlightedNetworkOption,
} from "#network-options-section"
import type {
  ClientRecord,
  DevicePairingKind,
  ComputerOuterApart,
  ComputerOuterUpdate,
  ComputerKind,
  ComputerRecord,
  ComputerStatus,
  ComputersPairing,
  ComputersLead,
  ComputersPairingCommand,
  ComputersRecord,
  ComputersUnavailablePolicy,
  OuterComputersSurfaceInput,
} from "#internal/computers-contract"
import {
  DevicePairingMakeAction,
  DevicePairingProgressResource,
  ComputerContinuityResource,
  ComputerUpdateAction,
  ComputersPairingAction,
  ComputersSchedulingUpdateAction,
  OuterComputersResource,
  deviceConnectRoutes,
} from "#internal/computers"
import type { AppSettingsCommandLine } from "#internal/app-settings-contract"
import {
  AppSettingsCommandLineAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import {
  multiComputerUpdateButtonLabel,
  useOuterUpdatesController,
} from "#outer-updates"

const COMPUTER_ICON = {
  laptop: "laptop",
  desktop: "tablet",
  cloud: "cloud",
  gpu: "chip",
} satisfies Readonly<
  Record<ComputerKind, "laptop" | "tablet" | "cloud" | "chip">
>
const STATUS_LABEL = {
  available: "Available",
  idle: "Idle",
  offline: "Offline",
  paired: "Paired",
} satisfies Readonly<Record<ComputerStatus, string>>
const UNAVAILABLE_POLICIES: ReadonlyArray<ComputersUnavailablePolicy> = [
  "use-another-computer",
  "wait",
  "fail",
]
const UNAVAILABLE_LABEL = {
  "use-another-computer": "Use another computer",
  wait: "Wait for it",
  fail: "Fail the work",
} satisfies Readonly<Record<ComputersUnavailablePolicy, string>>

const nextOf = <T extends string>(options: ReadonlyArray<T>, current: T): T =>
  options[(options.indexOf(current) + 1) % options.length] ?? current

const computerLabel = (computer: ComputerRecord): string =>
  computer.label ?? computer.name

const CONFIGURE_ID = "configure"

const commandLineStatusLine = (commandLine: AppSettingsCommandLine): string =>
  commandLine.shadowedBy !== undefined
    ? `Another outer at ${commandLine.shadowedBy} runs first in a new terminal. Remove it to use this app's.`
    : commandLine.installedPath === undefined
      ? "Run Outer from any terminal as outer."
      : commandLine.onPath
        ? `Installed at ${commandLine.installedPath}. Open a new terminal to use it.`
        : `Installed at ${commandLine.installedPath}, which is not on your PATH yet. Add its folder to your PATH to run outer.`

const CommandLineRow = ({
  commandLine,
  highlighted,
}: {
  readonly commandLine: AppSettingsCommandLine
  readonly highlighted: boolean
}) => {
  const change = useAction(AppSettingsCommandLineAction)
  const pending =
    change.state.active.length > 0 || change.state.queued.length > 0
  const installed = commandLine.installedPath !== undefined
  return (
    <SettingsRow
      variant="page"
      highlighted={highlighted}
      title="Outer CLI"
      description={
        change.state.latest._tag === "expected-failure"
          ? `${installed ? "The Outer CLI could not be removed." : "The Outer CLI could not be installed."} ${commandLineStatusLine(commandLine)}`
          : commandLineStatusLine(commandLine)
      }
      control={{
        kind: "custom",
        node: (
          <Button
            variant="native"
            size="settings"
            disabled={pending}
            loading={pending}
            onPress={() =>
              change.execute({
                version: 1,
                step: installed ? "remove" : "install",
              })
            }
          >
            {installed ? "Remove" : "Install"}
          </Button>
        ),
      }}
    />
  )
}

type PairingControl =
  | "this-computer"
  | "computers"
  | "host"
  | "clients"
  | "offline"

const computerDescription = (computer: ComputerRecord): string =>
  computer.label === undefined
    ? computer.detail
    : `${computer.label} · ${computer.detail}`

const ClientRow = ({
  client,
  busy,
  onRemove,
}: {
  readonly client: ClientRecord
  readonly busy: boolean
  readonly onRemove: () => void
}) => {
  const [confirming, setConfirming] = useState(false)
  const action = client.kind === "phone" ? "Remove" : "Sign out"
  return (
    <SettingsRow
      variant="page"
      title={client.name}
      description={client.detail}
      control={
        client.current
          ? { kind: "value", value: "This device" }
          : {
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="ghost"
                  disabled={busy}
                  onPress={() => {
                    if (confirming) onRemove()
                    else setConfirming(true)
                  }}
                >
                  {confirming ? `Confirm ${action.toLowerCase()}` : action}
                </Button>
              ),
            }
      }
    />
  )
}

const RemoveButton = ({
  name,
  busy,
  onRemove,
}: {
  readonly name: string
  readonly busy: boolean
  readonly onRemove: () => void
}) => {
  const [confirming, setConfirming] = useState(false)
  return (
    <Button
      size="settings"
      variant="ghost"
      tone={confirming ? "critical" : undefined}
      disabled={busy}
      label={confirming ? `Confirm remove ${name}` : `Remove ${name}`}
      onPress={() => {
        if (confirming) onRemove()
        else setConfirming(true)
      }}
    >
      {confirming ? "Confirm remove" : "Remove"}
    </Button>
  )
}

const RemoveComputer = ({
  computer,
  busy,
  onRemove,
}: {
  readonly computer: ComputerRecord
  readonly busy: boolean
  readonly onRemove: () => void
}) => (
  <SettingsRow
    variant="page"
    title="Remove from your computers"
    description="It stops sharing your Spaces and tasks. A computer Outer set up for you on a provider, such as exe.dev, is deleted there with everything on it; any other computer can be paired again."
    control={{
      kind: "custom",
      node: (
        <RemoveButton
          key={computer.id}
          name={computer.name}
          busy={busy}
          onRemove={onRemove}
        />
      ),
    }}
  />
)

const outerControl = (
  computerName: string,
  update: ComputerOuterUpdate,
  busy: boolean,
  onUpdate: () => void,
): SettingsRowControl => {
  switch (update.status) {
    case "available":
    case "failed":
      return {
        kind: "custom",
        node: (
          <Button
            size="settings"
            variant="native"
            disabled={busy}
            onPress={onUpdate}
          >
            Update
          </Button>
        ),
      }
    case "checking":
      return { kind: "value", value: "Checking" }
    case "running": {
      const percent = update.downloadPercent
      if (
        update.phase === "downloading" &&
        percent !== undefined &&
        percent > 0 &&
        percent < 100
      ) {
        return {
          kind: "custom",
          node: (
            <ProgressBar
              value={percent}
              width={96}
              label={`Downloading update on ${computerName}`}
            />
          ),
        }
      }
      return {
        kind: "custom",
        node: (
          <StatusBadge
            signal="running"
            label={update.phase === "downloaded" ? "Restarting" : "Updating"}
          />
        ),
      }
    }
    case "current":
      return { kind: "value", value: "Up to date" }
    case "unknown":
      return { kind: "value", value: "" }
    default:
      return update.status satisfies never
  }
}

const readinessControl = (
  state: NonNullable<ComputerRecord["readiness"]>,
): SettingsRowControl => {
  const readiness = computerReadinessSummaryOf(state)
  return {
    kind: "custom",
    node: <StatusBadge signal={readiness.signal} label={readiness.label} />,
  }
}

const updateOffered = (update: ComputerOuterUpdate | undefined) =>
  update?.status === "available" ||
  update?.status === "failed" ||
  update?.status === "running"

const exchangeControl = (
  state: NonNullable<ComputerRecord["exchange"]>,
): SettingsRowControl => {
  const exchange = computerExchangeSummaryOf(state)
  return {
    kind: "custom",
    node: <StatusBadge signal={exchange.signal} label={exchange.label} />,
  }
}

const syncFaultControl = (
  busy: boolean,
  onResync: () => void,
): SettingsRowControl => ({
  kind: "custom",
  node: (
    <>
      <StatusBadge signal="attention" label="Out of sync" />
      <Button
        size="settings"
        variant="native"
        disabled={busy}
        onPress={onResync}
      >
        Resync
      </Button>
    </>
  ),
})

const SYNC_CATCHING_UP_CONTROL: SettingsRowControl = {
  kind: "custom",
  node: <StatusBadge signal="running" label="Catching up" />,
}

const outerApartControl = (
  apart: ComputerOuterApart,
  busy: boolean,
  onUpdate: (computerId: string) => void,
): SettingsRowControl => {
  const mark = computerOuterApartMarkOf(apart.state)
  const target = apart.updateComputerId
  return {
    kind: "custom",
    node: (
      <>
        {target !== undefined && apart.state === "this_older" ? null : (
          <StatusBadge signal={mark.signal} label={mark.label} />
        )}
        {target === undefined ? null : (
          <Button
            size="settings"
            variant="native"
            disabled={busy}
            onPress={() => onUpdate(target)}
          >
            {computerOuterApartActionOf(apart.state)}
          </Button>
        )}
      </>
    ),
  }
}

const leadLabelOf = (
  lead: ComputersLead | undefined,
  computers: ReadonlyArray<ComputerRecord>,
) => {
  const acting = lead?.on === true ? lead.acting : null
  const away = computers.find((computer) => computer.id === lead?.away)?.name
  return (computerId: string) =>
    acting !== computerId
      ? undefined
      : away === undefined
        ? "Host"
        : `Hosting while ${away} is away`
}

const ComputersGroup = ({
  computers,
  busy,
  highlighted,
  leadLabel,
  checkNote,
  failure,
  updatesInProgress,
  updatesAggregatePercent,
  updatesButtonLabel,
  updatesDueCount,
  onUpdate,
  onOpenUpdates,
  onCheckAll,
  onResync,
  onRemove,
}: {
  readonly computers: ReadonlyArray<ComputerRecord>
  readonly leadLabel: (computerId: string) => string | undefined
  readonly busy: boolean
  readonly highlighted: boolean
  readonly checkNote: string | undefined
  readonly failure: string | undefined
  readonly updatesInProgress: number
  readonly updatesAggregatePercent: number
  readonly updatesButtonLabel: string
  readonly updatesDueCount: number
  readonly onUpdate: (computerId: string) => void
  readonly onOpenUpdates: () => void
  readonly onCheckAll: () => void
  readonly onResync: (computerId: string) => void
  readonly onRemove: (computer: ComputerRecord) => void
}) => {
  const apart = computers.filter(
    (computer) => computer.outerApart !== undefined,
  ).length
  const heldForUpdate = computers.some((computer) => computer.heldForUpdate)
  const reporting =
    heldForUpdate ||
    apart > 0 ||
    computers.some((computer) => computer.update !== undefined)
  const due = updatesDueCount
  const checking = computers.some(
    (computer) => computer.update?.status === "checking",
  )
  const summary =
    checkNote ??
    (heldForUpdate
      ? "Update Outer on this computer to read changes it has saved from your lead."
      : updatesInProgress > 0
        ? `Updating ${updatesInProgress} ${updatesInProgress === 1 ? "computer" : "computers"} to a newer Outer.`
        : checking
          ? "Checking your computers for a newer Outer."
          : due === 0 && apart === 0
            ? "Every computer that reports its Outer is up to date."
            : [
                due === 0
                  ? undefined
                  : `${due} ${due === 1 ? "computer" : "computers"} can update to a newer Outer.`,
                apart === 0 ? undefined : computersApartSentence(apart),
              ]
                .filter((part) => part !== undefined)
                .join(" "))
  return (
    <SettingsGroup label="Computers" variant="page" alert={failure}>
      {reporting ? (
        <SettingsRow
          variant="page"
          highlighted={highlighted}
          title="Outer updates"
          description={summary}
          wrapDescription={
            heldForUpdate || apart > 0 || checkNote !== undefined
          }
          actions={
            <IconButton
              icon="refresh"
              label={checking ? "Checking for updates" : "Check for updates"}
              size="compact"
              disabled={busy || checking || updatesInProgress > 0}
              onPress={onCheckAll}
            />
          }
          control={{
            kind: "custom",
            node:
              updatesInProgress > 0 ? (
                <OuterUpdatesProgressButton
                  percent={updatesAggregatePercent}
                  indeterminate={updatesAggregatePercent <= 8}
                  label="View update progress"
                  onPress={onOpenUpdates}
                />
              ) : (
                <Button
                  size="settings"
                  variant={due > 0 ? "solid" : "native"}
                  disabled={busy || due === 0}
                  onPress={onOpenUpdates}
                >
                  {due > 0 ? updatesButtonLabel : "Update all"}
                </Button>
              ),
          }}
        />
      ) : null}
      {computers.map((computer) => (
        <SettingsRow
          key={computer.id}
          variant="page"
          title={computer.name}
          description={[
            leadLabel(computer.id),
            computerDescription(computer),
            computer.channelDetail,
            computer.syncFault ?? computer.syncCatchingUp,
            computer.heldForUpdate
              ? "Some changes are saved here and will appear when Outer can read them."
              : computer.update?.detail,
          ]
            .filter((part) => part !== undefined && part !== "")
            .join(" · ")}
          wrapDescription={
            computer.channelDetail !== undefined ||
            computer.syncFault !== undefined ||
            computer.syncCatchingUp !== undefined ||
            computer.heldForUpdate === true ||
            computer.outerApart !== undefined
          }
          actions={
            computer.removable ? (
              <RemoveButton
                name={computer.name}
                busy={busy}
                onRemove={() => onRemove(computer)}
              />
            ) : undefined
          }
          control={
            computer.heldForUpdate
              ? outerApartControl(
                  computer.update?.status === "running"
                    ? { state: "this_updating" }
                    : { state: "this_older", updateComputerId: computer.id },
                  busy,
                  onUpdate,
                )
              : computer.outerApart !== undefined
                ? outerApartControl(computer.outerApart, busy, onUpdate)
                : computer.readiness !== undefined
                  ? readinessControl(computer.readiness)
                  : computer.syncFault !== undefined &&
                      !updateOffered(computer.update)
                    ? syncFaultControl(busy, () => onResync(computer.id))
                    : computer.syncCatchingUp !== undefined &&
                        !updateOffered(computer.update)
                      ? SYNC_CATCHING_UP_CONTROL
                      : computer.exchange !== undefined &&
                          !updateOffered(computer.update)
                        ? exchangeControl(computer.exchange)
                        : computer.update === undefined ||
                            computer.update.status === "unknown"
                          ? {
                              kind: "value",
                              value: STATUS_LABEL[computer.status],
                            }
                          : outerControl(
                              computer.name,
                              computer.update,
                              busy,
                              () => onUpdate(computer.id),
                            )
          }
        />
      ))}
    </SettingsGroup>
  )
}

const LeadGroup = ({
  lead,
  computers,
  busy,
  failure,
  leadLabel,
  onOrder,
}: {
  readonly lead: ComputersLead
  readonly computers: ReadonlyArray<ComputerRecord>
  readonly leadLabel: (computerId: string) => string | undefined
  readonly busy: boolean
  readonly failure: string | undefined
  readonly onOrder: (order: ReadonlyArray<string>) => void
}) => {
  const byId = new Map(computers.map((computer) => [computer.id, computer]))
  const nameOf = (computerId: string) =>
    byId.get(computerId)?.name ?? "another computer"
  const order = lead.order.filter((computerId) => byId.has(computerId))
  const [chosen, ...rest] = order
  if (chosen === undefined || rest.length === 0) return null
  return (
    <>
      <SettingsGroup label="Host computer" variant="page" alert={failure}>
        <SettingsPicker
          label="Host"
          description="The host keeps your computers in sync and decides where work goes when one is away."
          options={order.map((computerId) => ({
            value: computerId,
            label: nameOf(computerId),
          }))}
          value={chosen}
          disabled={busy}
          onChange={(value) =>
            onOrder([
              value,
              ...order.filter((computerId) => computerId !== value),
            ])
          }
        />
      </SettingsGroup>
      <SettingsGroup
        label="If the host is away"
        note="Outer tries these computers from the top. Drag one to change the order."
        variant="page"
      >
        <RowOrder
          label="Computers that host when the host is away"
          pending={busy}
          divided
          items={rest.map((computerId) => {
            const label = leadLabel(computerId)
            const kind = byId.get(computerId)?.kind ?? "laptop"
            return {
              id: computerId,
              content: (
                <SettingsRow
                  variant="page"
                  title={nameOf(computerId)}
                  leading={
                    <Icon name={COMPUTER_ICON[kind]} size={16} tone="subtle" />
                  }
                  {...(label === undefined ? {} : { description: label })}
                  control={{ kind: "custom", node: null }}
                />
              ),
            }
          })}
          onReorder={(ids) => onOrder([chosen, ...ids])}
        />
      </SettingsGroup>
    </>
  )
}

const ENDED_CODE =
  "That code no longer works. Switch between Client and Computer, or close and connect again, to make a new one."

const ConnectDevice = ({ pairing }: { readonly pairing: ComputersPairing }) => {
  const make = useAction(DevicePairingMakeAction)
  const managed = useManagedPolicySummary()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<DevicePairingKind>("client")
  const [seen, setSeen] = useState<unknown>(make.state.latest)
  const made = make.state.latest
  const fresh = open && made !== seen
  const shownPairing =
    fresh && made._tag === "succeeded" && made.value.pairing.kind === kind
      ? made.value.pairing
      : null
  const progress = useResource(DevicePairingProgressResource, {
    version: 1,
    pairingId: shownPairing?.pairingId ?? "",
  })
  const current =
    progress.status === "ready" || progress.status === "refreshing"
      ? progress.value
      : undefined
  const tracked =
    shownPairing !== null && current?.pairingId === shownPairing.pairingId
      ? current
      : undefined
  const added = tracked?.added?.name ?? null
  const error =
    fresh && made._tag === "expected-failure"
      ? made.presentation.label
      : tracked !== undefined && added === null && tracked.status !== "waiting"
        ? ENDED_CODE
        : undefined
  const start = (next: DevicePairingKind) => {
    setKind(next)
    make.execute({ version: 1, kind: next })
  }
  return (
    <>
      <ManagedControl
        reason={managedSummaryDenial(
          managed,
          managed?.limits.phones === false &&
            managed.limits.pairComputers === "none",
          "connecting a device",
        )}
      >
        <Button
          size="settings"
          variant="native"
          onPress={() => {
            setSeen(made)
            setOpen(true)
            start(kind)
          }}
        >
          Connect a device
        </Button>
      </ManagedControl>
      <ConnectDeviceDialog
        open={open}
        kind={kind}
        routes={deviceConnectRoutes(pairing, {
          kind,
          code: shownPairing?.code ?? "",
        })}
        code={shownPairing?.code ?? null}
        added={added}
        addedDetail={
          tracked?.added?.kind === "computer" ? (
            <ComputerSetupPairedSection
              computerId={tracked.added.id}
              name={tracked.added.name}
            />
          ) : undefined
        }
        busy={make.state.active.length > 0 || make.state.queued.length > 0}
        error={error}
        onKindChange={start}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

const COMPUTERS_TITLE = "Computers"
const COMPUTERS_DESCRIPTION = "Choose where Outer can run work."

const shownComputer = (
  record: ComputersRecord,
  selectedComputer: string | undefined,
) =>
  record.computers.find((candidate) => candidate.id === selectedComputer) ??
  record.computers[0]

const ComputersSkeleton = () => (
  <SettingsPage
    title={COMPUTERS_TITLE}
    description={COMPUTERS_DESCRIPTION}
    action={<SettingsControlSkeleton control="button" />}
  >
    <SettingsSkeleton label="Loading computers">
      <SettingsGroupSkeleton
        rows={[
          { control: "value" },
          { control: "value" },
          { control: "switch" },
        ]}
      />
      <SettingsGroupSkeleton
        rows={[
          { control: "button" },
          { control: "value" },
          { control: "value" },
        ]}
      />
      <SettingsGroupSkeleton
        rows={[
          { leading: "mark", control: "switch" },
          { leading: "mark", control: "switch" },
        ]}
      />
      <SettingsGroupSkeleton
        rows={[
          { control: "select" },
          { control: "select" },
          { control: "select" },
        ]}
      />
      <SettingsGroupSkeleton
        rows={[{ control: "select" }, { control: "select" }]}
      />
      <StorageBreakdownSkeleton />
    </SettingsSkeleton>
  </SettingsPage>
)

const ConfigureComputers = ({
  record,
  commandLine,
  selectedComputer,
  field,
}: {
  readonly record: ComputersRecord
  readonly commandLine: AppSettingsCommandLine | undefined
  readonly selectedComputer: string | undefined
  readonly field: string | undefined
}) => {
  const updateComputer = useAction(ComputerUpdateAction)
  const updateScheduling = useAction(ComputersSchedulingUpdateAction)
  const pairing = useAction(ComputersPairingAction)
  const continuity = useResource(ComputerContinuityResource, {})
  const live =
    continuity.status === "ready" || continuity.status === "refreshing"
      ? continuity.value
      : null
  const outerUpdates = useOuterUpdatesController()
  const [seenOutcome, setSeenOutcome] = useState<unknown>(pairing.state.latest)
  const computer = shownComputer(record, selectedComputer)
  const scheduling = record.scheduling
  const busy =
    pairing.state.active.length > 0 || pairing.state.queued.length > 0
  const latest = pairing.state.latest
  const error =
    latest !== seenOutcome && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const [ranFrom, setRanFrom] = useState<PairingControl>()
  const run = (from: PairingControl, command: ComputersPairingCommand) => {
    setSeenOutcome(latest)
    setRanFrom(from)
    return pairing.execute({ version: 1, command })
  }
  const failureIn = (control: PairingControl) =>
    ranFrom === control ? error : undefined
  return (
    <SettingsPage
      title={COMPUTERS_TITLE}
      description={COMPUTERS_DESCRIPTION}
      action={
        <>
          <ConnectDevice pairing={record.pairing} />
        </>
      }
    >
      {computer === undefined ? null : (
        <SettingsGroup
          label={computerLabel(computer)}
          variant="page"
          alert={failureIn("this-computer")}
        >
          {computer.availableForTask === undefined ? null : (
            <SettingsRow
              variant="page"
              highlighted={field === "available-for-task"}
              title="Available for work"
              description="Allow eligible tasks to run on this computer."
              control={{
                kind: "switch",
                checked: computer.availableForTask,
                onChange: (checked) =>
                  updateComputer.execute({
                    version: 1,
                    computerId: computer.id,
                    patch: { availableForTask: checked },
                  }),
              }}
            />
          )}
          <SettingsRow
            variant="page"
            highlighted={field === "computer-name"}
            title="Computer name"
            description="Shown when choosing where work should run."
            control={
              computer.names.length > 1
                ? {
                    kind: "select",
                    value: computer.name,
                    onPress: () =>
                      updateComputer.execute({
                        version: 1,
                        computerId: computer.id,
                        patch: { name: nextOf(computer.names, computer.name) },
                      }),
                  }
                : { kind: "value", value: computer.name }
            }
          />
          {computer.outerName === undefined ? null : (
            <SettingsRow
              variant="page"
              highlighted={field === "outer-name"}
              title="Name on your computers"
              description="Tasks on any of your computers reach this computer's services at this name."
              control={{ kind: "value", value: computer.outerName }}
            />
          )}
          {computer.removable || record.outerNames === undefined ? null : (
            <SettingsRow
              variant="page"
              highlighted={field === "outer-names"}
              title="Make .outer names work for every program on this Mac"
              description={
                record.outerNames.reason ??
                "Asks for your administrator password once. Turn it off to undo it."
              }
              control={{
                kind: "switch",
                checked: record.outerNames.state === "on",
                disabled: busy,
                onChange: (checked) =>
                  run("this-computer", {
                    _tag: "outer-names",
                    enabled: checked,
                  }),
              }}
            />
          )}
          {computer.removable || commandLine === undefined ? null : (
            <CommandLineRow
              commandLine={commandLine}
              highlighted={field === "command-line"}
            />
          )}
          {computer.defaultForNewTask === undefined ? null : (
            <SettingsRow
              variant="page"
              highlighted={field === "default-for-new-task"}
              title="Default for new work"
              description="Prefer this computer when no location is selected."
              control={{
                kind: "switch",
                checked: computer.defaultForNewTask,
                onChange: (checked) =>
                  updateComputer.execute({
                    version: 1,
                    computerId: computer.id,
                    patch: { defaultForNewTask: checked },
                  }),
              }}
            />
          )}
          {computer.removable ? (
            <RemoveComputer
              computer={computer}
              busy={busy}
              onRemove={() =>
                run("this-computer", {
                  _tag: "remove",
                  computerId: computer.id,
                })
              }
            />
          ) : null}
        </SettingsGroup>
      )}
      <ComputersGroup
        computers={record.computers.map((saved) => {
          const entry =
            live === null
              ? saved
              : {
                  ...saved,
                  channelDetail: channelDetailOf(live.connection, saved.id),
                }
          if (
            entry.removable ||
            outerUpdates.updates?.status !== "up-to-date" ||
            entry.update === undefined
          )
            return entry
          if (
            compareReleaseVersions(
              entry.update.version,
              outerUpdates.updates.currentVersion,
            ) > 0
          )
            return entry
          return {
            ...entry,
            update: {
              version: outerUpdates.updates.currentVersion,
              currentVersion: outerUpdates.updates.currentVersion,
              status: "current" as const,
              detail: `Runs Outer ${outerUpdates.updates.currentVersion}, the newest.`,
            },
          }
        })}
        busy={busy || outerUpdates.busy}
        leadLabel={leadLabelOf(record.lead, record.computers)}
        highlighted={field === "outer-updates"}
        checkNote={outerUpdates.error}
        failure={failureIn("computers")}
        updatesInProgress={outerUpdates.summary.inProgressItems.length}
        updatesAggregatePercent={outerUpdates.summary.aggregatePercent}
        updatesButtonLabel={multiComputerUpdateButtonLabel(
          outerUpdates.summary,
        )}
        updatesDueCount={outerUpdates.summary.dueItems.length}
        onCheckAll={outerUpdates.checkAll}
        onUpdate={(computerId) => outerUpdates.updateComputer(computerId)}
        onOpenUpdates={outerUpdates.openModal}
        onResync={(computerId) =>
          run("computers", { _tag: "resync", computerId })
        }
        onRemove={(target) =>
          run("computers", { _tag: "remove", computerId: target.id })
        }
      />
      {record.lead === undefined ? null : (
        <LeadGroup
          lead={record.lead}
          computers={record.computers}
          busy={busy}
          failure={failureIn("host")}
          leadLabel={leadLabelOf(record.lead, record.computers)}
          onOrder={(order) => run("host", { _tag: "lead-order", order })}
        />
      )}
      {computer === undefined ? null : (
        <ComputerSetupComputerSection
          computerId={computer.id}
          besideNetworkOptions
        />
      )}
      {computer === undefined ? null : (
        <NetworkOptionsSection
          key={computer.id}
          computerId={computer.id}
          here={!computer.removable}
          highlighted={highlightedNetworkOption(field)}
        />
      )}
      {live === null ? null : (
        <ComputerContinuitySection
          computer={computer}
          record={record}
          live={live}
          busy={busy}
          failure={failureIn("offline")}
          save={(access) => run("offline", { _tag: "offline", access })}
        />
      )}
      {computer === undefined ? null : (
        <ComputerStorageSection computerId={computer.id} />
      )}
      {record.clients.length === 0 ? null : (
        <SettingsGroup
          label="Clients"
          variant="page"
          alert={failureIn("clients")}
        >
          {record.clients.map((client) => (
            <ClientRow
              key={`${client.kind}:${client.id}`}
              client={client}
              busy={busy}
              onRemove={() =>
                run("clients", {
                  _tag: "remove-client",
                  kind: client.kind,
                  clientId: client.id,
                })
              }
            />
          ))}
        </SettingsGroup>
      )}
      {scheduling === undefined ? null : (
        <SettingsGroup label="Scheduling" variant="page">
          <SettingsRow
            variant="page"
            highlighted={field === "prefer-local-computers"}
            title="Prefer local computers"
            description="Run eligible work locally when available."
            control={{
              kind: "switch",
              checked: scheduling.preferLocalComputers,
              onChange: (checked) =>
                updateScheduling.execute({
                  version: 1,
                  patch: { preferLocalComputers: checked },
                }),
            }}
          />
          <SettingsRow
            variant="page"
            highlighted={field === "when-unavailable"}
            title="When a computer is unavailable"
            description="Continue on another eligible computer."
            control={{
              kind: "select",
              value: UNAVAILABLE_LABEL[scheduling.whenUnavailable],
              onPress: () =>
                updateScheduling.execute({
                  version: 1,
                  patch: {
                    whenUnavailable: nextOf(
                      UNAVAILABLE_POLICIES,
                      scheduling.whenUnavailable,
                    ),
                  },
                }),
            }}
          />
        </SettingsGroup>
      )}
      {outerUpdates.dialog}
    </SettingsPage>
  )
}

const ConfigureComputerOnceRead = ({
  record,
  computerId,
  selectedComputer,
  field,
}: {
  readonly record: ComputersRecord
  readonly computerId: string
  readonly selectedComputer: string | undefined
  readonly field: string | undefined
}) => {
  const network = useResource(NetworkOptionsResource, {
    version: 1,
    computerId,
  })
  const setup = useResource(OuterComputerSetupResource, { version: 1 })
  const appSettings = useResource(OuterAppSettingsResource, { version: 1 })
  const remote = record.computers.some(
    (entry) => entry.id === computerId && entry.removable,
  )
  return (!remote && network.status === "pending") ||
    setup.status === "pending" ||
    appSettings.status === "pending" ? (
    <ComputersSkeleton />
  ) : (
    <ConfigureComputers
      record={record}
      commandLine={
        appSettings.status === "ready" || appSettings.status === "refreshing"
          ? appSettings.value.commandLine
          : undefined
      }
      selectedComputer={selectedComputer}
      field={field}
    />
  )
}

export const OuterComputersPresentation = ({
  state,
  selectedComputer,
  field,
}: {
  readonly state: ResourceState<
    typeof OuterComputersResource.value,
    typeof OuterComputersResource.failure
  >
  readonly selectedComputer: string | undefined
  readonly field: string | undefined
}) => {
  switch (state.status) {
    case "ready":
    case "refreshing": {
      const computer = shownComputer(state.value, selectedComputer)
      return computer === undefined ? (
        <ConfigureComputers
          record={state.value}
          commandLine={undefined}
          selectedComputer={selectedComputer}
          field={field}
        />
      ) : (
        <ConfigureComputerOnceRead
          record={state.value}
          computerId={computer.id}
          selectedComputer={selectedComputer}
          field={field}
        />
      )
    }
    case "failed":
      return (
        <OuterThemeRegion as="main" surface="canvas" aria-label="Computers">
          <p role="alert" aria-label="Computers unavailable">
            Computers unavailable
          </p>
        </OuterThemeRegion>
      )
    case "disabled":
    case "pending":
      return <ComputersSkeleton />
    default:
      return state satisfies never
  }
}

export const OuterComputers = ({
  input,
}: {
  readonly input: OuterComputersSurfaceInput
}) => {
  const state = useResource(OuterComputersResource, { version: 1 })
  return (
    <OuterComputersPresentation
      state={state}
      selectedComputer={input.computer}
      field={input.field}
    />
  )
}

export const OuterComputersSidebar = ({
  selectedId,
  onSelectConfigure,
  onSelectComputer,
  titlebarInset,
  width,
}: {
  readonly selectedId: string | undefined
  readonly onSelectConfigure: () => void
  readonly onSelectComputer: (id: string) => void
  readonly titlebarInset?: boolean
  readonly width?: number
}) => {
  const state = useResource(OuterComputersResource, { version: 1 })
  const [filter, setFilter] = useState("")
  const record =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const computers = record?.computers ?? []
  return (
    <SectionSidebar
      title="Computers"
      groups={[
        {
          id: "configure",
          items: [{ id: CONFIGURE_ID, label: "Configure", icon: "settings" }],
        },
        ...(computers.length === 0
          ? []
          : [
              {
                id: "computers",
                label: "Your computers",
                items: computers.map((computer) => ({
                  id: computer.id,
                  label: computerLabel(computer),
                  icon: COMPUTER_ICON[computer.kind],
                  keywords: `${STATUS_LABEL[computer.status]} ${computer.detail}`,
                })),
              },
            ]),
      ]}
      selectedId={selectedId ?? CONFIGURE_ID}
      onSelect={(id) =>
        id === CONFIGURE_ID ? onSelectConfigure() : onSelectComputer(id)
      }
      search={{
        label: "Search computers",
        value: filter,
        onValueChange: setFilter,
      }}
      titlebarInset={titlebarInset}
      width={width}
    />
  )
}
