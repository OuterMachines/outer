import * as stylex from "@stylexjs/stylex"
import { useState } from "react"
import { Button } from "#components/button/button"
import { Markdown } from "#components/markdown/markdown"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { MessageForm } from "#components/message-form/message-form"
import { Text } from "#components/text/text"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { SearchField } from "#components/search-field/search-field"
import { StatusBadge } from "#components/status-badge/status-badge"
import {
  HarnessDownload,
  type HarnessDownloadOption,
} from "#components/onboarding-model-step/onboarding-model-step"
import { styles } from "#components/onboarding-agents-step/onboarding-agents-step.stylex"

type AgentOption = {
  readonly id: string
  readonly name: string
  readonly monogram: string
  readonly image?: string
  readonly description?: string
  readonly detected?: boolean
}

const installationPhaseLabels = {
  queued: "Waiting",
  preparing: "Preparing integration",
  verifying: "Checking files",
  copying: "Copying files",
  prepared: "Prepared",
  configuring: "Finishing setup",
}

export function OnboardingAgentsStep({
  agents,
  selected,
  onToggle,
  onBack,
  onConfirm,
  confirmed = false,
  loading = false,
  confirmDisabled = false,
  installation,
  downloads = [],
  awaitingPacks = [],
  emptyMessage = "No agents are available yet. You can add agents later in Settings.",
  onRetry,
  retrying = false,
}: {
  readonly agents: ReadonlyArray<AgentOption>
  readonly selected: ReadonlyArray<string>
  readonly onToggle: (id: string) => void
  readonly onBack?: () => void
  readonly onConfirm: () => void
  readonly confirmed?: boolean
  readonly loading?: boolean
  readonly confirmDisabled?: boolean
  readonly installation?: {
    readonly installed: ReadonlyArray<string>
    readonly progress: ReadonlyArray<{
      readonly pluginId: string
      readonly operationName?: string
      readonly phase: keyof typeof installationPhaseLabels
      readonly prepared: boolean
    }>
  }
  readonly downloads?: ReadonlyArray<HarnessDownloadOption>
  readonly awaitingPacks?: ReadonlyArray<string>
  readonly emptyMessage?: string
  readonly onRetry?: () => void
  readonly retrying?: boolean
}) {
  const [query, setQuery] = useState("")
  const hasSelection = agents.some((agent) => selected.includes(agent.id))
  const installing = installation !== undefined
  const choosing = !confirmed && !installing
  const search = query.trim().toLocaleLowerCase()
  const visibleAgents = agents
    .filter((agent) => choosing || selected.includes(agent.id))
    .filter(
      (agent) =>
        !choosing ||
        [agent.name, agent.id, agent.description]
          .join(" ")
          .toLocaleLowerCase()
          .includes(search),
    )
    .toSorted(
      (left, right) =>
        Number(right.detected === true) - Number(left.detected === true) ||
        left.name.localeCompare(right.name) ||
        left.id.localeCompare(right.id),
    )
  return (
    <MessageForm label="Select your agents">
      <Markdown source="Choose the agents you’d like to use." />
      <Text size="caption" tone="subtle">
        Outer sets up an integration for each selected agent, including agents
        already on your machine.
      </Text>
      {choosing ? (
        <SearchField
          label="Search agents"
          value={query}
          onValueChange={setQuery}
        />
      ) : null}
      <div
        {...stylex.props(styles.list, styles.scroll)}
        role="group"
        aria-label="Your agents"
      >
        {visibleAgents.map((agent) => {
          const isSelected = selected.includes(agent.id)
          const progress = installation?.progress.find(
            (entry) => entry.pluginId === agent.id,
          )
          const download = downloads.find((entry) => entry.id === agent.id)
          const pluginInstalled =
            (confirmed && isSelected) ||
            installation?.installed.includes(agent.id) === true
          const packPending =
            isSelected &&
            (download !== undefined || awaitingPacks.includes(agent.id))
          const ready = pluginInstalled && !packPending
          const active =
            isSelected &&
            !ready &&
            progress !== undefined &&
            progress.phase !== "queued" &&
            progress.phase !== "prepared"
          const installationLabel = ready
            ? "Ready"
            : pluginInstalled
              ? download?.failure
                ? "Download failed"
                : download?.detail === "Installing"
                  ? "Installing"
                  : "Downloading"
              : progress
                ? `${installationPhaseLabels[progress.phase]}${progress.operationName ? ` · ${progress.operationName}` : ""}`
                : "Waiting to start"
          return (
            <div key={agent.id} {...stylex.props(styles.agent)}>
              <button
                type="button"
                role="checkbox"
                aria-label={agent.name}
                aria-checked={isSelected}
                disabled={confirmed || installing}
                onClick={() => onToggle(agent.id)}
                {...stylex.props(
                  styles.row,
                  styles.selectable,
                  isSelected && styles.selected,
                )}
              >
                <PluginMark
                  monogram={agent.monogram}
                  image={agent.image}
                  size={32}
                />
                <span
                  {...stylex.props(styles.name)}
                  aria-live={installing ? "polite" : undefined}
                  aria-atomic="true"
                >
                  <span>{agent.name}</span>
                  {(installing || confirmed) && isSelected ? (
                    <Text size="micro" tone="subtle">
                      {installationLabel}
                    </Text>
                  ) : agent.description ? (
                    <Text size="micro" tone="subtle" truncate>
                      {agent.description}
                    </Text>
                  ) : null}
                </span>
                {agent.detected ? (
                  <StatusBadge signal="complete" label="Detected" />
                ) : null}
                <span
                  {...stylex.props(styles.check, isSelected && styles.checked)}
                  aria-hidden="true"
                >
                  {isSelected ? "✓" : ""}
                </span>
              </button>
              {active ? (
                <div
                  {...stylex.props(styles.agentTrack)}
                  role="progressbar"
                  aria-label={`${agent.name} installation`}
                  aria-valuetext={installationLabel}
                >
                  <div {...stylex.props(styles.bounce)} />
                </div>
              ) : null}
            </div>
          )
        })}
        {choosing && agents.length === 0 ? (
          <Text size="caption" tone="subtle">
            {emptyMessage}
          </Text>
        ) : null}
        {choosing && agents.length === 0 && onRetry ? (
          <div>
            <Button loading={retrying} onPress={onRetry}>
              Try again
            </Button>
          </div>
        ) : null}
        {choosing && agents.length > 0 && visibleAgents.length === 0 ? (
          <Text size="caption" tone="subtle">
            No agents match your search.
          </Text>
        ) : null}
      </div>
      {confirmed
        ? null
        : downloads.map((download) => (
            <HarnessDownload key={download.id} download={download} />
          ))}
      <div {...stylex.props(styles.actions)}>
        <MessageConfirmation
          disabled={confirmed || installing}
          onBack={onBack}
          onConfirm={onConfirm}
          confirmDisabled={confirmed || confirmDisabled}
          loading={loading || installing}
          loadingLabel={
            installing
              ? selected.length > 0
                ? "Installing"
                : "Saving"
              : undefined
          }
          confirmLabel={
            confirmed ? "Confirmed" : hasSelection ? "Confirm" : "Do this later"
          }
        />
      </div>
    </MessageForm>
  )
}
