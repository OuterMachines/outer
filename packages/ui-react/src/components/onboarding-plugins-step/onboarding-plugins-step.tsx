import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import { useState } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { Markdown } from "#components/markdown/markdown"
import { MarketplacePage } from "#components/marketplace-page/marketplace-page"
import { MarketplaceSection } from "#components/marketplace-section/marketplace-section"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { MessageForm } from "#components/message-form/message-form"
import { PluginCard } from "#components/plugin-card/plugin-card"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { Text } from "#components/text/text"
import { styles } from "#components/onboarding-plugins-step/onboarding-plugins-step.stylex"

export function OnboardingPluginsStep({
  options,
  value,
  onChange,
  onBack,
  onConfirm,
  confirmed = false,
  disabled = false,
  installation,
  confirmationMessage = "Selection saved for installation.",
}: {
  readonly options: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly monogram: string
    readonly image?: string
    readonly color?: string
    readonly defaultSelected: boolean
  }>
  readonly value: ReadonlyArray<string>
  readonly onChange: (value: ReadonlyArray<string>) => void
  readonly onBack: () => void
  readonly onConfirm: () => void
  readonly confirmed?: boolean
  readonly disabled?: boolean
  readonly installation?: {
    readonly pluginIds: ReadonlyArray<string>
    readonly installed: ReadonlyArray<string>
    readonly message?: string
    readonly progress?: ReadonlyArray<{
      readonly pluginId: string
      readonly installingPluginId?: string
      readonly phase:
        | "queued"
        | "preparing"
        | "verifying"
        | "copying"
        | "prepared"
        | "configuring"
      readonly prepared: boolean
    }>
  }
  readonly confirmationMessage?: string
}) {
  const [reviewing, setReviewing] = useState(false)
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState("all")
  const count = value.length
  const pluginCount = `${count} ${count === 1 ? "plugin" : "plugins"}`
  const installing = installation !== undefined
  const activePlugins =
    installation?.pluginIds.map((id) => ({
      id,
      option: options.find((option) => option.id === id),
    })) ?? []
  const activePlugin =
    activePlugins.length === 1 ? activePlugins[0]?.option : undefined
  const installedCount = value.filter((id) =>
    installation?.installed.includes(id),
  ).length
  const progress = installation?.progress ?? []
  const preparingCount = value.filter(
    (id) =>
      installation?.installed.includes(id) ||
      progress.some((entry) => entry.pluginId === id && entry.prepared),
  ).length
  const currentOperations = [
    ...new Map(
      progress.flatMap((entry) =>
        entry.installingPluginId
          ? [[entry.installingPluginId, entry] as const]
          : [],
      ),
    ).values(),
  ]
  const phaseLabels = {
    queued: "Waiting for",
    preparing: "Preparing",
    verifying: "Verifying",
    copying: "Copying",
    prepared: "Prepared",
    configuring: "Setting up",
  }
  const configuring =
    progress.length > 0 &&
    progress.every(
      (entry) => entry.phase === "configuring" || entry.phase === "prepared",
    )
  const operationSummary = currentOperations
    .map(
      (entry) =>
        `${phaseLabels[entry.phase]} ${options.find((option) => option.id === entry.installingPluginId)?.name ?? entry.installingPluginId}`,
    )
    .join(" · ")
  const summary = installing
    ? progress.length > 0
      ? operationSummary ||
        (configuring
          ? "Applying plugin settings and creating resources…"
          : "Waiting for the next plugin…")
      : activePlugins.length > 0
        ? `Installing ${activePlugins.map(({ id, option }) => option?.name ?? id).join(", ")}`
        : (installation.message ?? "Preparing your plugins…")
    : `${pluginCount} ${confirmed ? "installed" : "ready to install"}`
  const detail = installing
    ? progress.length > 0
      ? `Step ${configuring ? 2 : 1} of 2 · ${preparingCount} of ${count} plugins prepared · ${installedCount} installed`
      : `${installedCount} of ${count} plugins installed`
    : confirmed
      ? "Installation complete"
      : "Review & add plugins"
  const visible = options.filter(
    (option) =>
      (category !== "selected" || value.includes(option.id)) &&
      (category !== "defaults" || option.defaultSelected) &&
      option.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const sections = [
    {
      label: "Default plugins",
      options: visible.filter((option) => option.defaultSelected),
    },
    {
      label: "More plugins",
      options: visible.filter((option) => !option.defaultSelected),
    },
  ].filter((section) => section.options.length > 0)
  return (
    <>
      <MessageForm label="Set up plugins">
        <Markdown source="Let’s set up your plugins." />
        <button
          type="button"
          aria-label="Review & add plugins"
          aria-haspopup="dialog"
          disabled={disabled || confirmed || installing}
          onClick={() => setReviewing(true)}
          {...stylex.props(styles.reviewButton)}
        >
          {activePlugin ? (
            <PluginMark
              image={activePlugin.image}
              monogram={activePlugin.monogram}
              color={activePlugin.color}
              size={32}
            />
          ) : (
            <span {...stylex.props(styles.summaryIcon)} aria-hidden="true">
              <Icon name="store" size={18} tone="inherit" />
            </span>
          )}
          <span
            {...stylex.props(styles.copy)}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            <Text size="caption" strong truncate>
              {summary}
            </Text>
            <Text size="micro" tone="subtle" truncate>
              {detail}
            </Text>
          </span>
          {installing ? null : <Icon name="chevron" size={14} tone="inherit" />}
        </button>
        {confirmed ? (
          <div role="status">
            <Text size="micro" tone="subtle">
              {count === 0
                ? "You can install plugins later from Plugins."
                : confirmationMessage}
            </Text>
          </div>
        ) : null}
        <div {...stylex.props(styles.actions)}>
          <MessageConfirmation
            disabled={disabled}
            onBack={onBack}
            onConfirm={onConfirm}
            confirmDisabled={confirmed}
            loading={installing}
            loadingLabel="Installing"
            confirmLabel={
              installing
                ? "Installing"
                : confirmed
                  ? count === 0
                    ? "Skipped"
                    : "Confirmed"
                  : count === 0
                    ? "Skip for now"
                    : `Install ${pluginCount}`
            }
          />
        </div>
      </MessageForm>
      <Dialog
        isOpen={reviewing}
        onOpenChange={setReviewing}
        purpose="info"
        padding={0}
        width={840}
        maxHeight="min(780px, calc(100dvh - 48px))"
        aria-label="Plugins marketplace"
        xstyle={[modalSurface.surface, p0.floatingCard, styles.dialog]}
      >
        <div {...stylex.props(styles.modal)}>
          <div {...stylex.props(styles.close)}>
            <IconButton
              icon="close"
              label="Close marketplace"
              native
              onPress={() => setReviewing(false)}
            />
          </div>
          <div {...stylex.props(styles.marketplace)}>
            <MarketplacePage
              embedded
              title="Marketplace"
              search={{
                label: "Search plugins",
                value: query,
                onValueChange: setQuery,
              }}
              categories={{
                items: [
                  { id: "all", label: `All ${options.length}` },
                  { id: "defaults", label: "Defaults" },
                  { id: "selected", label: `To install ${count}` },
                ],
                selected: category,
                onSelect: setCategory,
              }}
              empty={
                sections.length === 0
                  ? query.trim()
                    ? "No plugins match your search."
                    : "No plugins selected."
                  : undefined
              }
            >
              {sections.map((section) => (
                <MarketplaceSection key={section.label} label={section.label}>
                  {section.options.map((option) => {
                    const selected = value.includes(option.id)
                    return (
                      <PluginCard
                        key={option.id}
                        name={option.name}
                        monogram={option.monogram}
                        image={option.image}
                        color={option.color}
                        description={
                          option.defaultSelected
                            ? "Included in the default set"
                            : "Available to add"
                        }
                        action={{
                          label: selected ? "Remove" : "Add",
                          selected,
                          disabled: disabled || confirmed || installing,
                          onPress: () =>
                            onChange(
                              selected
                                ? value.filter((id) => id !== option.id)
                                : [...value, option.id],
                            ),
                        }}
                      />
                    )
                  })}
                </MarketplaceSection>
              ))}
            </MarketplacePage>
          </div>
          <footer {...stylex.props(styles.footer)}>
            <span {...stylex.props(styles.copy)} role="status">
              <Text size="caption">{`${pluginCount} to install`}</Text>
              <Text size="micro" tone="subtle">
                Nothing installed yet.
              </Text>
            </span>
            <Button size="startup" onPress={() => setReviewing(false)}>
              Done
            </Button>
          </footer>
        </div>
      </Dialog>
    </>
  )
}
