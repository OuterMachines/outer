import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Button,
  HostedSetupDialog,
  Icon,
  type HostedSetupChoice,
  type HostedSetupProgress,
  type HostedSetupStepState,
  SettingsGroup,
  SettingsRow,
} from "@outer/ui-react"
import { useState } from "react"

import {
  type HostedComputer,
  HostedComputerDestroyAction,
  HostedComputersResource,
  type HostedSetupChoices,
  HostedSetupChoicesResource,
  type HostedSetupOperation,
  HostedSetupOperationResource,
  HostedSetupOperationsResource,
  HostedSetupStartAction,
} from "#hosted-setup-data"
import { OuterComputersResource } from "#internal/computers"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { NetworkOptionsResource } from "#network-options-data"
import { networkOptionField } from "#network-options-section"

const STOCK_IMAGE = "stock"

const openLink = (url: string) => {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}

const stepState = (
  state: HostedSetupOperation["state"],
): HostedSetupStepState =>
  state === "needs_you"
    ? "needs_you"
    : state === "paired"
      ? "paired"
      : state === "failed" || state === "timed_out" || state === "cancelled"
        ? "failed"
        : "working"

const progressOf = (
  name: string,
  detail: string | null,
  operation: HostedSetupOperation,
): HostedSetupProgress => ({
  name,
  detail,
  steps: operation.progress.flatMap((step) =>
    step.message === undefined
      ? []
      : [
          {
            state: stepState(step.state),
            message: step.message,
            link: step.link ?? null,
          },
        ],
  ),
})

const SETUP_STATUS = {
  working: "Setting up",
  needs_you: "Waiting for you",
  paired: "Ready",
  failed: "Did not finish",
} satisfies Record<HostedSetupStepState, string>

type OpenSetup = {
  readonly name: string
  readonly detail: string | null
  readonly operationId: string
}

const unfinishedSetups = (
  operations: ReadonlyArray<HostedSetupOperation>,
  providerId: string,
) => {
  const newest = new Map<string, HostedSetupOperation>()
  for (const operation of operations.toSorted((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  ))
    if (
      operation.providerId === providerId &&
      !newest.has(operation.computerId)
    )
      newest.set(operation.computerId, operation)
  return new Map(
    [...newest].filter(([, operation]) => operation.state !== "paired"),
  )
}

const SetupRow = ({
  title,
  where,
  operation,
  onOpen,
}: {
  readonly title: string
  readonly where: string
  readonly operation: HostedSetupOperation
  readonly onOpen: () => void
}) => {
  const live = useResource(HostedSetupOperationResource, {
    version: 1,
    operationId: operation.operationId,
  })
  const state = stepState(
    live.status === "ready" || live.status === "refreshing"
      ? live.value.state
      : operation.state,
  )
  return (
    <SettingsRow
      title={title}
      description={[where, SETUP_STATUS[state]].join(" · ")}
      variant="page"
      control={{ kind: "navigate" }}
      onPress={onOpen}
    />
  )
}

const lastChoice = (
  computers: ReadonlyArray<HostedComputer>,
): HostedSetupChoice | null => {
  const newest = computers.toSorted((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  )[0]
  return newest === undefined
    ? null
    : {
        region: newest.region,
        size: newest.size,
        imageRef: newest.imageRef === STOCK_IMAGE ? "" : newest.imageRef,
      }
}

const HostedSetupProgressView = ({
  name,
  detail,
  operationId,
  onClose,
}: {
  readonly name: string
  readonly detail: string | null
  readonly operationId: string
  readonly onClose: () => void
}) => {
  const operation = useResource(HostedSetupOperationResource, {
    version: 1,
    operationId,
  })
  const progress =
    operation.status === "ready" || operation.status === "refreshing"
      ? progressOf(name, detail, operation.value)
      : {
          name,
          detail,
          steps: [
            {
              state: "working" as const,
              message: `Starting to set up ${name}.`,
              link: null,
            },
          ],
        }
  return (
    <HostedSetupDialog
      providers={[]}
      networks={[]}
      busy={false}
      progress={progress}
      onSubmit={onClose}
      onOpenLink={openLink}
      onClose={onClose}
    />
  )
}

const NetworkFirstRow = ({
  computerId,
  networks,
  providerLabel,
}: {
  readonly computerId: string
  readonly networks: HostedSetupChoices["networks"]
  readonly providerLabel: string
}) => {
  const navigation = useOuterRootViewNavigation()
  const state = useResource(NetworkOptionsResource, { version: 1, computerId })
  const view =
    (state.status === "ready" || state.status === "refreshing") &&
    state.value.kind === "view"
      ? state.value.view
      : null
  if (view === null) return null
  const offered = view.options.filter((option) =>
    networks.some((network) => network.optionId === option.optionId),
  )
  const first = offered[0]
  if (
    first === undefined ||
    offered.some((option) => option.on && option.state === "ready")
  )
    return null
  const label = offered.map((option) => option.label).join(" or ")
  return (
    <SettingsRow
      title={`Set up ${label} first`}
      description={`Outer reaches computers on ${providerLabel} over ${label}, and this computer is not on it yet.`}
      variant="page"
      leading={<Icon name="alert" size={16} tone="attention" />}
      control={{ kind: "navigate" }}
      onPress={() =>
        navigation.open(
          "/settings",
          `?section=computers&itemKind=computer&itemId=${encodeURIComponent(computerId)}&field=${encodeURIComponent(networkOptionField(first.optionId))}`,
        )
      }
    />
  )
}

const DeleteComputerButton = ({
  name,
  busy,
  onDelete,
}: {
  readonly name: string
  readonly busy: boolean
  readonly onDelete: () => void
}) => {
  const [confirming, setConfirming] = useState(false)
  return (
    <Button
      size="settings"
      variant="ghost"
      tone={confirming ? "critical" : undefined}
      disabled={busy}
      label={confirming ? `Confirm delete ${name}` : `Delete ${name}`}
      onPress={() => {
        if (confirming) onDelete()
        else setConfirming(true)
      }}
    >
      {confirming ? "Confirm delete" : "Delete"}
    </Button>
  )
}

export const HostedComputersPluginSection = ({
  pluginId,
  accountLabel,
  accountHeld,
}: {
  readonly pluginId: string
  readonly accountLabel: string
  readonly accountHeld: boolean
}) => {
  const choices = useResource(HostedSetupChoicesResource, { version: 1 })
  const ready =
    choices.status === "ready" || choices.status === "refreshing"
      ? choices.value
      : null
  const provider = (ready?.providers ?? []).find(
    (candidate) => candidate.pluginId === pluginId,
  )
  if (ready === null || provider === undefined) return null
  return (
    <HostedComputers
      choices={ready}
      provider={provider}
      accountLabel={accountLabel}
      accountHeld={accountHeld}
    />
  )
}

const HostedComputers = ({
  choices,
  provider,
  accountLabel,
  accountHeld,
}: {
  readonly choices: HostedSetupChoices
  readonly provider: HostedSetupChoices["providers"][number]
  readonly accountLabel: string
  readonly accountHeld: boolean
}) => {
  const start = useAction(HostedSetupStartAction)
  const destroy = useAction(HostedComputerDestroyAction)
  const computers = useResource(OuterComputersResource, { version: 1 })
  const known =
    computers.status === "ready" || computers.status === "refreshing"
      ? computers.value.computers
      : []
  const here = known.find((computer) => !computer.removable)
  const nameOf = (computerId: string) =>
    known.find((computer) => computer.id === computerId)?.name ?? computerId
  const [refreshKey, setRefreshKey] = useState(0)
  const deleting =
    destroy.state.active.length > 0 || destroy.state.queued.length > 0
  const deleted =
    destroy.state.latest._tag === "succeeded"
      ? String(destroy.state.latest.executionId)
      : "none"
  const hostedComputers = useResource(HostedComputersResource, {
    version: 1,
    refreshKey: `${provider.id}:${String(refreshKey)}:${deleted}`,
  })
  const operations = useResource(HostedSetupOperationsResource, {
    version: 1,
    refreshKey: `${provider.id}:${String(refreshKey)}`,
  })
  const [open, setOpen] = useState(false)
  const [reopened, setReopened] = useState<OpenSetup | null>(null)
  const [seen, setSeen] = useState<unknown>(start.state.latest)
  const [name, setName] = useState("")
  const [detail, setDetail] = useState<string | null>(null)
  const latest = start.state.latest
  const fresh = open && latest !== seen
  const busy = start.state.active.length > 0 || start.state.queued.length > 0
  const listed =
    hostedComputers.status === "ready" ||
    hostedComputers.status === "refreshing"
      ? hostedComputers.value.filter(
          (computer) =>
            computer.providerId === provider.id &&
            computer.state !== "destroyed",
        )
      : []
  const setups = unfinishedSetups(
    operations.status === "ready" || operations.status === "refreshing"
      ? operations.value
      : [],
    provider.id,
  )
  const regionLabel = (region: string) =>
    provider.regions.find((choice) => choice.value === region)?.label ?? region
  const reopen = (setup: HostedSetupOperation, region: string | null) =>
    setReopened({
      name: setup.displayName ?? setup.computerId,
      detail: [
        provider.label,
        ...(region === null ? [] : [regionLabel(region)]),
      ].join(" · "),
      operationId: setup.operationId,
    })
  const sizeLabel = (size: HostedComputer["size"]) =>
    provider.sizes.find((candidate) => candidate.value === size)?.label ?? size
  const error =
    fresh && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const close = () => {
    setSeen(start.state.latest)
    setOpen(false)
    setReopened(null)
    setRefreshKey((current) => current + 1)
  }
  return (
    <>
      <SettingsGroup label={`Computers on ${provider.label}`} variant="page">
        {listed.map((computer) => {
          const setup = setups.get(computer.computerId)
          return setup === undefined ? (
            <SettingsRow
              key={computer.computerId}
              title={nameOf(computer.computerId)}
              description={[
                computer.state,
                computer.region,
                sizeLabel(computer.size),
              ].join(" · ")}
              variant="page"
              control={{
                kind: "custom",
                node: (
                  <DeleteComputerButton
                    name={nameOf(computer.computerId)}
                    busy={deleting}
                    onDelete={() =>
                      destroy.execute({
                        version: 1,
                        computerId: computer.computerId,
                      })
                    }
                  />
                ),
              }}
            />
          ) : (
            <SetupRow
              key={computer.computerId}
              title={setup.displayName ?? computer.computerId}
              where={computer.region}
              operation={setup}
              onOpen={() => reopen(setup, computer.region)}
            />
          )
        })}
        {[...setups.values()]
          .filter(
            (setup) =>
              !listed.some(
                (computer) => computer.computerId === setup.computerId,
              ),
          )
          .map((setup) => (
            <SetupRow
              key={setup.computerId}
              title={setup.displayName ?? setup.computerId}
              where={provider.label}
              operation={setup}
              onOpen={() => reopen(setup, null)}
            />
          ))}
        {destroy.state.latest._tag === "expected-failure" ? (
          <SettingsRow
            title="The computer was not deleted"
            description={destroy.state.latest.presentation.label}
            variant="page"
            leading={<Icon name="alert" size={16} tone="attention" />}
            control={{ kind: "value", value: "" }}
          />
        ) : null}
        {here === undefined ? null : (
          <NetworkFirstRow
            computerId={here.id}
            networks={choices.networks}
            providerLabel={provider.label}
          />
        )}
        <SettingsRow
          title="Set up a computer"
          description={
            accountHeld
              ? `A computer on ${provider.label} that runs your Tasks while this one is closed, made with your default ${accountLabel}.`
              : `Add your ${accountLabel} above first; Outer makes the computer with it.`
          }
          variant="page"
          control={{ kind: "navigate" }}
          onPress={
            accountHeld
              ? () => {
                  setSeen(start.state.latest)
                  setOpen(true)
                }
              : undefined
          }
        />
      </SettingsGroup>
      {reopened !== null ? (
        <HostedSetupProgressView
          name={reopened.name}
          detail={reopened.detail}
          operationId={reopened.operationId}
          onClose={close}
        />
      ) : !open ? null : fresh && latest._tag === "succeeded" ? (
        <HostedSetupProgressView
          name={name}
          detail={detail}
          operationId={latest.value.operationId}
          onClose={close}
        />
      ) : (
        <HostedSetupDialog
          providers={[provider]}
          networks={choices.networks.map((network) => ({
            id: network.optionId,
            label: network.label,
            credentialLabel: network.credential?.label ?? null,
          }))}
          last={lastChoice(listed)}
          busy={busy}
          error={error}
          progress={null}
          onSubmit={(draft) => {
            setName(draft.name)
            setDetail(
              [
                provider.label,
                provider.regions.find((choice) => choice.value === draft.region)
                  ?.label ?? draft.region,
              ].join(" · "),
            )
            start.execute({ version: 1, start: draft })
          }}
          onOpenLink={openLink}
          onClose={close}
        />
      )}
    </>
  )
}
