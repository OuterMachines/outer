import * as stylex from "@stylexjs/stylex"
import { Selector, type SelectorOptionData } from "@astryxdesign/core/Selector"
import { Button } from "#components/button/button"
import { Markdown } from "#components/markdown/markdown"
import { MessageForm } from "#components/message-form/message-form"
import { styles as fieldStyles } from "#components/message-form/message-form.stylex"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { ProgressBar } from "#components/progress-bar/progress-bar"
import {
  PickerButton,
  type SettingsPickerGroup,
  type SettingsPickerOption,
} from "#components/settings-picker/settings-picker"
import type { Types } from "effect"
import { Text } from "#components/text/text"
import { SettingsRow } from "#components/settings-row/settings-row"
import { styles as pickerStyles } from "#components/settings-picker/settings-picker.stylex"
import { styles } from "#components/onboarding-model-step/onboarding-model-step.stylex"

export type ModelPickerOption = {
  readonly id: string
  readonly label: string
  readonly agent?: string
  readonly agentImage?: string
  readonly provider?: string
  readonly available?: boolean
  readonly signInExpired?: boolean
  readonly variants?: ReadonlyArray<string>
}

export type HarnessDownloadOption = {
  readonly id: string
  readonly name: string
  readonly percent: number
  readonly detail: string
  readonly failure: string | null
  readonly retrying: boolean
  readonly onRetry: () => void
  readonly activity?: string
  readonly failedLabel?: string
}

export function HarnessDownload({
  download,
}: {
  readonly download: HarnessDownloadOption
}) {
  const failed = download.failure !== null
  const activity = download.activity ?? "Downloading"
  return (
    <div
      {...stylex.props(fieldStyles.field, styles.field)}
      role="status"
      aria-live="polite"
    >
      <div {...stylex.props(styles.fieldHeader)}>
        <span {...stylex.props(fieldStyles.label, styles.fieldLabel)}>
          {failed
            ? (download.failedLabel ??
              `${download.name} could not be downloaded`)
            : `${activity} ${download.name}…`}
        </span>
        {failed ? (
          <Button
            size="card"
            variant="ghost"
            loading={download.retrying}
            onPress={download.onRetry}
          >
            Retry
          </Button>
        ) : (
          <ProgressBar
            value={download.percent}
            label={`${activity} ${download.name}`}
          />
        )}
      </div>
      <div {...stylex.props(styles.description)}>
        <Text size="micro" tone={failed ? "critical" : "subtle"}>
          {download.failure ?? download.detail}
        </Text>
      </div>
    </div>
  )
}

function modelOrder(left: ModelPickerOption, right: ModelPickerOption) {
  return (
    (left.agent ?? "").localeCompare(right.agent ?? "") ||
    right.label.localeCompare(left.label, undefined, {
      numeric: true,
      sensitivity: "base",
    })
  )
}

export function ModelPicker({
  label,
  description,
  options,
  selected,
  onSelect,
  disabled,
  loading,
  reasoning,
  onSelectReasoning,
  reasoningFallbackLabel,
  presentation = "onboarding",
}: {
  readonly label: string
  readonly description?: string
  readonly options: ReadonlyArray<ModelPickerOption>
  readonly selected?: string
  readonly onSelect: (id: string) => void
  readonly disabled: boolean
  readonly loading: boolean
  readonly reasoning?: string
  readonly onSelectReasoning?: (value: string) => void
  readonly reasoningFallbackLabel?: string
  readonly presentation?: "onboarding" | "settings"
}) {
  const variants = options.find((option) => option.id === selected)?.variants
  const thinking =
    onSelectReasoning && variants && variants.length > 0 ? (
      <Selector
        label={`${label} thinking`}
        isLabelHidden
        value={reasoning ?? ""}
        options={[
          ...(reasoningFallbackLabel
            ? [{ value: "", label: reasoningFallbackLabel }]
            : []),
          ...variants.map((value) => ({
            value,
            label: value.charAt(0).toUpperCase() + value.slice(1),
          })),
        ]}
        renderValue={(item: SelectorOptionData) =>
          item.value === "" ? item.label : `${item.label} thinking`
        }
        indicatorPosition="start"
        onChange={onSelectReasoning}
        isDisabled={disabled || loading}
        variant="ghost"
        size="sm"
        xstyle={styles.reasoningPicker}
      />
    ) : null
  const pickerPresentation = presentation === "settings" ? "settings" : "field"
  const picker = (
    <PickerButton
      label={label}
      presentation={pickerPresentation}
      groups={[
        ...new Map(
          options.flatMap((option) => {
            if (option.agent === undefined) return []
            const group: Types.Mutable<SettingsPickerGroup> = {
              id: option.agent,
              name: option.agent,
              monogram: option.agent.slice(0, 1).toLocaleUpperCase(),
            }
            if (option.agentImage !== undefined) group.image = option.agentImage
            return [[option.agent, group] as const]
          }),
        ).values(),
      ]}
      options={options.map((option) => {
        const detail = [
          option.provider,
          option.available === false
            ? option.signInExpired === true
              ? "Sign-in expired"
              : "Not connected"
            : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
        const entry: Types.Mutable<SettingsPickerOption> = {
          value: option.id,
          label: option.label,
        }
        if (detail !== "") entry.detail = detail
        if (option.agent !== undefined) entry.groupId = option.agent
        return entry
      })}
      value={selected}
      placeholder={loading ? "Loading models…" : "Choose a model"}
      unavailableLabel="Unavailable model"
      disabled={disabled || loading || options.length === 0}
      onChange={onSelect}
    />
  )
  if (presentation === "settings")
    return (
      <SettingsRow
        title={label}
        variant="page"
        wrapDescription
        {...(description === undefined ? {} : { description })}
        control={{
          kind: "custom",
          node: (
            <span {...stylex.props(styles.settingsControls)}>
              {thinking}
              <span {...stylex.props(pickerStyles.control)}>{picker}</span>
            </span>
          ),
        }}
      />
    )
  return (
    <div {...stylex.props(fieldStyles.field, styles.field)}>
      <div {...stylex.props(styles.fieldHeader)}>
        <span {...stylex.props(fieldStyles.label, styles.fieldLabel)}>
          {label}
        </span>
        {thinking}
      </div>
      {picker}
      {description ? (
        <div {...stylex.props(styles.description)}>
          <Text size="micro" tone="subtle">
            {description}
          </Text>
        </div>
      ) : null}
    </div>
  )
}

export function OnboardingModelStep({
  name,
  options,
  selected,
  voiceOptions,
  selectedVoice,
  onSelectVoice,
  permissionOptions,
  selectedPermission,
  onSelectPermission,
  dictationOptions = [],
  selectedDictation,
  onSelectDictation,
  reasoning,
  permissionReasoning,
  onSelectReasoning,
  onSelectPermissionReasoning,
  onSelect,
  onBack,
  onConfirm,
  onSkip,
  skipped = false,
  confirmed,
  loading = false,
  downloads = [],
  expiredSignIn,
}: {
  readonly name: string
  readonly options: ReadonlyArray<ModelPickerOption>
  readonly voiceOptions: ReadonlyArray<ModelPickerOption>
  readonly selectedVoice: string | null
  readonly onSelectVoice: (id: string | null) => void
  readonly permissionOptions: ReadonlyArray<ModelPickerOption>
  readonly selectedPermission?: string
  readonly onSelectPermission: (id: string) => void
  readonly dictationOptions?: ReadonlyArray<ModelPickerOption>
  readonly selectedDictation?: string
  readonly onSelectDictation?: (id: string) => void
  readonly reasoning?: string
  readonly permissionReasoning?: string
  readonly onSelectReasoning: (value: string) => void
  readonly onSelectPermissionReasoning: (value: string) => void
  readonly selected?: string
  readonly onSelect: (id: string) => void
  readonly onBack: () => void
  readonly onConfirm: () => void
  readonly onSkip?: () => void
  readonly skipped?: boolean
  readonly confirmed: boolean
  readonly loading?: boolean
  readonly downloads?: ReadonlyArray<HarnessDownloadOption>
  readonly expiredSignIn?: string
}) {
  return (
    <MessageForm label="Default models">
      <Markdown source="Choose your default models." />
      <Text size="caption" tone="subtle">
        {`Choose the models ${name} uses for tasks, voice, and permission reviews.`}
      </Text>
      <Text size="caption" tone="subtle">
        You can set these up later in Settings.
      </Text>
      <div {...stylex.props(styles.fields)}>
        {confirmed
          ? null
          : downloads.map((download) => (
              <HarnessDownload key={download.id} download={download} />
            ))}
        <ModelPicker
          label="Default model"
          reasoning={reasoning}
          onSelectReasoning={onSelectReasoning}
          options={options.toSorted(modelOrder)}
          selected={selected}
          onSelect={onSelect}
          disabled={confirmed}
          loading={loading}
        />
        <ModelPicker
          label="Voice model"
          options={[{ id: "none", label: "None" }, ...voiceOptions]}
          selected={selectedVoice ?? "none"}
          onSelect={(id) => onSelectVoice(id === "none" ? null : id)}
          disabled={confirmed}
          loading={loading}
        />
        <ModelPicker
          label="Auto approve model"
          description="Reviews permission requests before they reach you."
          reasoning={permissionReasoning}
          onSelectReasoning={onSelectPermissionReasoning}
          options={permissionOptions.toSorted(modelOrder)}
          selected={selectedPermission}
          onSelect={onSelectPermission}
          disabled={confirmed}
          loading={loading}
        />
        {onSelectDictation === undefined ? null : (
          <ModelPicker
            label="Dictation"
            description="Turns your speech into text when you dictate a message."
            options={[{ id: "none", label: "None" }, ...dictationOptions]}
            selected={selectedDictation ?? "none"}
            onSelect={onSelectDictation}
            disabled={confirmed}
            loading={loading}
          />
        )}
      </div>
      {!loading &&
      downloads.length === 0 &&
      (options.length === 0 || permissionOptions.length === 0) ? (
        <div {...stylex.props(styles.fieldGroup)} role="status">
          <Text size="micro" tone="subtle">
            {options.length === 0
              ? expiredSignIn !== undefined
                ? `Your ${expiredSignIn} sign-in has expired. Go back and sign in again, or do this later.`
                : "No connected models were found for your selected agents. Go back to connect an account or do this later."
              : "No connected permission review models were found. Go back to connect an account or do this later."}
          </Text>
        </div>
      ) : null}
      <div {...stylex.props(styles.actions)}>
        <MessageConfirmation
          disabled={confirmed}
          onBack={onBack}
          onConfirm={onConfirm}
          confirmDisabled={
            loading ||
            !options.some((option) => option.id === selected) ||
            !permissionOptions.some(
              (option) => option.id === selectedPermission,
            )
          }
          confirmLabel={
            confirmed ? (skipped ? "Set up later" : "Confirmed") : "Confirm"
          }
        />
        {!confirmed && onSkip ? (
          <Button size="card" variant="ghost" onPress={onSkip}>
            Do this later
          </Button>
        ) : null}
      </div>
    </MessageForm>
  )
}
