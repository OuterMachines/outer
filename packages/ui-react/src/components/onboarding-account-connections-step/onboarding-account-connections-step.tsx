import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import { useState } from "react"
import { Markdown } from "#components/markdown/markdown"
import { MessageForm } from "#components/message-form/message-form"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { Text } from "#components/text/text"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { Icon } from "#components/icon/icon"
import { styles as modalStyles } from "#components/onboarding-account-connections-step/onboarding-account-connections-step.stylex"
import { Button } from "#components/button/button"
import { RunningIcon } from "#icons/running/running"
import { SearchField } from "#components/search-field/search-field"
import { styles } from "#components/onboarding-agents-step/onboarding-agents-step.stylex"

type AccountConnectionOption = {
  readonly id: string
  readonly name: string
  readonly monogram: string
  readonly image?: string
  readonly sourcePlugin?: { readonly id: string; readonly name: string }
  readonly canImport: boolean
  readonly imported: boolean
  readonly connected: boolean
  readonly status?: string
  readonly methods: ReadonlyArray<{
    readonly providerId: string
    readonly label: string
    readonly instructions: string | null
  }>
}

const preferredAccounts = [
  "openai-codex",
  "openai",
  "claude-code",
  "anthropic",
  "cursor",
  "opencode",
  "opencode-go",
]

function accountPriority(entry: AccountConnectionOption) {
  if (entry.canImport) return 0
  const preferred = preferredAccounts.indexOf(entry.id)
  if (preferred !== -1) return preferred + 1
  return entry.sourcePlugin?.id === "pi"
    ? preferredAccounts.length + 1
    : preferredAccounts.length + 2
}

export function OnboardingAccountConnectionsStep({
  options,
  onImportAccounts,
  onConnect,
  accountCount,
  onBack,
  onConfirm,
  confirmed,
  disabled = false,
  onOpenConnection,
  importingId,
  connecting: connectionPending = false,
}: {
  readonly options: ReadonlyArray<AccountConnectionOption>
  readonly onImportAccounts: (id: string) => void
  readonly onConnect: (providerId: string) => void
  readonly accountCount: number
  readonly onBack: () => void
  readonly onConfirm: () => void
  readonly confirmed: boolean
  readonly disabled?: boolean
  readonly onOpenConnection?: (id: string) => void
  readonly importingId?: string
  readonly connecting?: boolean
}) {
  const [connecting, setConnecting] = useState<string>()
  const [query, setQuery] = useState("")
  const search = query.trim().toLocaleLowerCase()
  const visibleOptions = options
    .toSorted(
      (left, right) =>
        accountPriority(left) - accountPriority(right) ||
        left.name.localeCompare(right.name) ||
        left.id.localeCompare(right.id),
    )
    .filter((entry) =>
      [
        entry.name,
        entry.id,
        entry.sourcePlugin?.name,
        entry.sourcePlugin?.id,
        ...entry.methods.map((method) => method.label),
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(search),
    )
  const provider = options.find((entry) => entry.id === connecting)
  const pending = connectionPending || importingId !== undefined
  return (
    <>
      <MessageForm label="Connect your accounts">
        <Markdown source="Let’s connect your accounts." />
        <Text size="caption" tone="subtle">
          Connect accounts for your installed plugins, or import them from a
          detected agent.
        </Text>
        <SearchField
          label="Search accounts and providers"
          value={query}
          onValueChange={setQuery}
        />
        <div
          {...stylex.props(styles.list, modalStyles.accountList)}
          role="group"
          aria-label="Account connections"
        >
          {visibleOptions.map((entry) => (
            <div key={entry.id}>
              <div {...stylex.props(styles.row)}>
                <PluginMark
                  monogram={entry.monogram}
                  image={entry.image}
                  size={32}
                />
                <span {...stylex.props(styles.name, modalStyles.accountName)}>
                  <span {...stylex.props(modalStyles.accountLine)}>
                    {entry.name}
                  </span>
                  <span {...stylex.props(modalStyles.accountLine)}>
                    <Text size="micro" tone="subtle" truncate>
                      {entry.imported || entry.connected
                        ? "Connected"
                        : entry.canImport
                          ? "Detected"
                          : entry.methods
                              .map((method) => method.label)
                              .join(" / ")}
                    </Text>
                  </span>
                  <span
                    {...stylex.props(modalStyles.accountLine)}
                    role={entry.canImport ? "status" : undefined}
                  >
                    <Text size="micro" tone="subtle" truncate>
                      {entry.status ||
                        (entry.sourcePlugin
                          ? `Provided by ${entry.sourcePlugin.name}`
                          : null)}
                    </Text>
                  </span>
                </span>
                {entry.canImport ? (
                  <button
                    type="button"
                    aria-label={`Import accounts from ${entry.name}`}
                    disabled={
                      disabled || confirmed || entry.imported || pending
                    }
                    aria-busy={importingId === entry.id || undefined}
                    onClick={() => onImportAccounts(entry.id)}
                    {...stylex.props(
                      styles.connect,
                      importingId === entry.id && modalStyles.importing,
                    )}
                  >
                    {importingId === entry.id ? (
                      <>
                        Importing
                        <RunningIcon size={14} tone="inherit" />
                      </>
                    ) : entry.imported ? (
                      "Imported"
                    ) : (
                      "Import accounts"
                    )}
                  </button>
                ) : null}
                {entry.methods.length > 0 ? (
                  <button
                    type="button"
                    aria-label={`${entry.connected ? "Manage" : "Connect"} ${entry.name}`}
                    disabled={disabled || confirmed || pending}
                    onClick={() =>
                      onOpenConnection
                        ? onOpenConnection(entry.id)
                        : setConnecting(entry.id)
                    }
                    {...stylex.props(styles.connect)}
                  >
                    {entry.connected ? "Manage" : "Connect"}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
          {options.length === 0 ? (
            <Text size="caption" tone="subtle">
              No account connections available. You can add more plugins in
              Settings.
            </Text>
          ) : null}
          {options.length > 0 && visibleOptions.length === 0 ? (
            <Text size="caption" tone="subtle">
              No accounts or providers match your search.
            </Text>
          ) : null}
        </div>
        <div role="status" aria-live="polite">
          <Text size="micro" tone="subtle">
            {`${visibleOptions.length} of ${options.length} options · ${accountCount} ${accountCount === 1 ? "account" : "accounts"} connected`}
          </Text>
        </div>
        <div {...stylex.props(styles.actions)}>
          <MessageConfirmation
            disabled={disabled || confirmed}
            loading={pending}
            loadingLabel="Connecting"
            onBack={onBack}
            onConfirm={onConfirm}
            confirmLabel={
              confirmed
                ? "Confirmed"
                : accountCount > 0
                  ? "Confirm"
                  : "Do this later"
            }
          />
        </div>
      </MessageForm>
      <Dialog
        isOpen={provider !== undefined}
        onOpenChange={(open: boolean) => {
          if (!open) setConnecting(undefined)
        }}
        purpose="info"
        width={440}
        padding={0}
        maxHeight="calc(100dvh - 48px)"
        xstyle={[modalSurface.surface, p0.floatingCard, modalStyles.dialog]}
        aria-label={`Connect ${provider?.name ?? "account"}`}
      >
        <div {...stylex.props(modalStyles.content)}>
          <div {...stylex.props(modalStyles.header)}>
            <h2
              {...stylex.props(modalStyles.title)}
            >{`Connect ${provider?.name ?? "account"}`}</h2>
            <button
              type="button"
              aria-label="Close account connection"
              onClick={() => setConnecting(undefined)}
              {...stylex.props(modalStyles.close)}
            >
              <Icon name="close" size={16} tone="inherit" />
            </button>
          </div>
          {provider?.methods.map((method) => (
            <div key={method.providerId} {...stylex.props(modalStyles.method)}>
              <Text size="caption" strong>
                {method.label}
              </Text>
              <Text size="caption" tone="subtle">
                {method.instructions ??
                  `Connect your ${provider.name} account using ${method.label.toLowerCase() === "api key" ? "an API key" : method.label}.`}
              </Text>
            </div>
          ))}
          <Text size="micro" tone="subtle">
            Preview only. No credentials are needed or saved.
          </Text>
          <div {...stylex.props(modalStyles.actions)}>
            <Button
              size="startup"
              variant="muted"
              onPress={() => setConnecting(undefined)}
            >
              Cancel
            </Button>
            {provider?.methods.map((method) => (
              <Button
                key={method.providerId}
                size="startup"
                onPress={() => {
                  onConnect(method.providerId)
                  setConnecting(undefined)
                }}
              >
                {provider.methods.length === 1
                  ? "Preview connection"
                  : `Preview ${method.label}`}
              </Button>
            ))}
          </div>
        </div>
      </Dialog>
    </>
  )
}
