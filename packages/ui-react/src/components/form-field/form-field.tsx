import { RunningIcon } from "#icons/running/running"
import * as stylex from "@stylexjs/stylex"
import { Selector, type SelectorOptionData } from "@astryxdesign/core/Selector"
import {
  useRef,
  useState,
  useCallback,
  type ReactNode,
  type MouseEvent,
  type KeyboardEvent,
  type ChangeEvent,
} from "react"
import { Avatar } from "#components/avatar/avatar"
import { Button } from "#components/button/button"
import {
  CheckboxMenu,
  type CheckboxMenuChoice,
} from "#components/checkbox-menu/checkbox-menu"
import { Icon } from "#components/icon/icon"
import { styles } from "#components/form-field/form-field.stylex"
import { styles as question } from "#components/question-card/question-card.stylex"
import { Text } from "#components/text/text"
import { SettingsRow } from "#components/settings-row/settings-row"
import { PopupMenu } from "#components/popup-menu/popup-menu"
import { SecretInput } from "#components/secret-input/secret-input"

type FieldProps = {
  readonly label: string
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly disabled?: boolean
}

export function TextInput({
  label,
  value,
  onValueChange,
  disabled,
  secret = false,
  onCommit,
  onEnter,
  presentation = "form",
  placeholder,
  description,
  required,
  pattern,
  maxLength,
  trailingControl,
}: FieldProps & {
  readonly placeholder?: string
  readonly description?: string
  readonly required?: boolean
  readonly pattern?: string
  readonly maxLength?: number
  readonly trailingControl?: ReactNode
  readonly secret?: boolean
  readonly onCommit?: () => void
  readonly onEnter?: () => void
  readonly presentation?: "form" | "settings" | "settings-page" | "identity"
}) {
  const inputStyle = [
    styles.input,
    (presentation === "settings" || presentation === "settings-page") &&
      styles.settingsInput,
    presentation === "settings-page" && styles.settingsPageInput,
    presentation === "identity" && styles.identityInput,
  ]
  const inputProps = {
    "aria-label": label,
    placeholder,
    required,
    pattern,
    maxLength,
    value,
    disabled,
    autoComplete: "off",
    spellCheck: false,
    onChange: (event: ChangeEvent<HTMLInputElement>) =>
      onValueChange(event.currentTarget.value),
    onBlur: onCommit,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return
      if (onEnter) onEnter()
      else if (onCommit) event.currentTarget.blur()
    },
  }
  const input = secret ? (
    <SecretInput {...inputProps} label={label} xstyle={inputStyle} />
  ) : (
    <input {...inputProps} {...stylex.props(inputStyle)} type="text" />
  )
  if (presentation === "settings" || presentation === "settings-page")
    return (
      <SettingsRow
        title={label}
        description={description}
        variant={presentation === "settings-page" ? "page" : "panel"}
        control={{
          kind: "custom",
          node: (
            <>
              {input}
              {trailingControl}
            </>
          ),
        }}
      />
    )
  return (
    <label
      {...stylex.props(
        styles.label,
        presentation === "identity" && styles.identityLabel,
      )}
    >
      <Text
        tone={presentation === "identity" ? "subtle" : "muted"}
        size={presentation === "identity" ? "micro" : "body"}
      >
        {label}
      </Text>
      {input}
    </label>
  )
}

export function ChoiceInput({
  label,
  value,
  onValueChange,
  disabled,
  choices,
  onRequestOptions,
  presentation = "form",
  description,
  highlighted,
  busy = false,
  wrap = false,
}: FieldProps & {
  readonly onRequestOptions?: () => void
  readonly presentation?: "form" | "settings" | "settings-page" | "glass-bare"
  readonly description?: string
  readonly highlighted?: boolean
  readonly busy?: boolean
  readonly wrap?: boolean
  readonly choices: ReadonlyArray<{
    readonly value: string
    readonly label: string
    readonly disabled?: boolean
  }>
}) {
  const selector = (
    <Selector
      label={label}
      isLabelHidden
      value={value}
      isDisabled={disabled}
      onChange={onValueChange}
      options={[...choices]}
      placeholder="Choose…"
      hasSearch={choices.length > 7}
      indicatorPosition="start"
      renderOption={(option: SelectorOptionData) => (
        <span
          {...stylex.props(
            styles.optionLabel,
            wrap && styles.optionLabelWrapping,
          )}
          title={option.label ?? option.value}
        >
          {option.label ?? option.value}
        </span>
      )}
      searchPlaceholder={`Search ${label.toLowerCase()}`}
      width={
        presentation === "glass-bare"
          ? `${Math.min(30, Math.max(...choices.map((choice) => choice.label.length), 0) + 6)}ch`
          : "100%"
      }
      variant={presentation !== "form" ? "ghost" : "input"}
      size={presentation !== "form" ? "sm" : "md"}
      xstyle={[
        (presentation === "settings" || presentation === "settings-page") &&
          styles.settingsTrigger,
        presentation === "settings-page" && styles.settingsPageTrigger,
        presentation === "glass-bare" && styles.glassTrigger,
      ]}
      onClickCapture={(event: MouseEvent<HTMLButtonElement>) => {
        if (event.currentTarget.getAttribute("aria-expanded") === "false")
          onRequestOptions?.()
      }}
      onKeyDownCapture={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (
          ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key) &&
          event.currentTarget.getAttribute("aria-expanded") === "false"
        )
          onRequestOptions?.()
      }}
    />
  )
  if (presentation === "glass-bare") return selector
  if (presentation !== "form")
    return (
      <SettingsRow
        title={label}
        variant={presentation === "settings-page" ? "page" : "panel"}
        description={description}
        wrapDescription={wrap}
        highlighted={highlighted}
        control={{
          kind: "custom",
          node: (
            <span {...stylex.props(styles.busyControl)} aria-busy={busy}>
              {busy ? (
                <RunningIcon size={14} tone="muted" label={`Saving ${label}`} />
              ) : null}
              <span
                {...stylex.props(
                  styles.settingsControl,
                  presentation === "settings-page" &&
                    styles.settingsPageControl,
                )}
              >
                {selector}
              </span>
            </span>
          ),
        }}
      />
    )
  return (
    <div {...stylex.props(styles.label)}>
      <span aria-hidden="true">
        <Text tone="muted">{label}</Text>
      </span>
      {selector}
    </div>
  )
}

export function OptionListInput({
  label,
  value,
  onValueChange,
  disabled,
  options,
  busy,
}: FieldProps & {
  readonly options: ReadonlyArray<{
    readonly value: string
    readonly label: string
    readonly description: string
    readonly disabled?: boolean
  }>
  readonly busy?: string | undefined
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      {...stylex.props(styles.optionList)}
    >
      {options.map((option) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={disabled || option.disabled}
            onClick={() => {
              if (!checked) onValueChange(option.value)
            }}
            {...stylex.props(styles.option, checked && styles.optionChecked)}
          >
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.optionMark,
                checked && styles.optionMarkChecked,
              )}
            />
            <span {...stylex.props(styles.optionCopy)}>
              <Text size="caption" strong={checked}>
                {option.label}
              </Text>
              <Text size="micro" tone="subtle">
                {option.description}
              </Text>
            </span>
            {busy === option.value ? (
              <span {...stylex.props(styles.optionBusy)}>
                <RunningIcon
                  size={14}
                  tone="muted"
                  label={`Saving ${option.label}`}
                />
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export function OptionListActions({
  label,
  options,
  onSelect,
  selectedValue,
  disabled,
}: {
  readonly label: string
  readonly options: ReadonlyArray<{
    readonly value: string
    readonly label: string
    readonly description?: string
  }>
  readonly onSelect: (value: string) => void
  readonly selectedValue?: string
  readonly disabled?: boolean
}) {
  const [hoveredValue, setHoveredValue] = useState<string>()
  return (
    <div role="group" aria-label={label} {...stylex.props(styles.optionList)}>
      {options.map((option, index) => {
        const chosen = option.value === selectedValue
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={chosen}
            disabled={disabled}
            onClick={() => onSelect(option.value)}
            onPointerEnter={() => setHoveredValue(option.value)}
            onPointerLeave={() => setHoveredValue(undefined)}
            {...stylex.props(
              question.row,
              styles.actionOption,
              disabled && question.settledRow,
              chosen && question.chosenRow,
              disabled && !chosen && question.dimmed,
            )}
          >
            <span
              aria-hidden="true"
              {...stylex.props(question.badge, chosen && question.chosenBadge)}
            >
              {index + 1}
            </span>
            <span {...stylex.props(question.copy)}>
              <span {...stylex.props(question.label)}>{option.label}</span>
              {option.description ? (
                <span {...stylex.props(question.description)}>
                  {option.description}
                </span>
              ) : null}
            </span>
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.actionArrow,
                !disabled &&
                  option.value === hoveredValue &&
                  styles.actionArrowVisible,
              )}
            >
              <Icon name="arrow-down" size={16} tone="inherit" />
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function CodeInput({
  label,
  value,
  onValueChange,
  disabled,
  placeholder,
}: FieldProps & { readonly placeholder?: string }) {
  return (
    <textarea
      {...stylex.props(styles.code)}
      aria-label={label}
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      rows={8}
      wrap="off"
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      onChange={(event) => onValueChange(event.currentTarget.value)}
    />
  )
}

export function CheckboxChoiceInput({
  label,
  choices,
  disabled,
  onValuesChange,
  selectAllLabel,
  presentation = "settings",
}: {
  readonly label: string
  readonly choices: ReadonlyArray<CheckboxMenuChoice>
  readonly disabled?: boolean
  readonly selectAllLabel?: string
  readonly presentation?: "settings" | "settings-page"
  readonly onValuesChange: (values: ReadonlyArray<string>) => void
}) {
  return (
    <SettingsRow
      title={label}
      variant={presentation === "settings-page" ? "page" : "panel"}
      control={{
        kind: "custom",
        node: (
          <span
            {...stylex.props(
              styles.settingsControl,
              presentation === "settings-page" && styles.settingsPageControl,
            )}
          >
            <CheckboxMenu
              label={label}
              choices={choices}
              disabled={disabled}
              selectAllLabel={selectAllLabel}
              presentation={presentation}
              onValuesChange={onValuesChange}
            />
          </span>
        ),
      }}
    />
  )
}

export function FormLoading({
  presentation = "form",
}: {
  readonly presentation?: "form" | "settings"
}) {
  return (
    <div
      role="status"
      aria-label="Loading settings"
      aria-busy="true"
      {...stylex.props(
        styles.loading,
        presentation === "settings" && styles.loadingSettings,
      )}
    >
      {["Loading"].map((label) =>
        presentation === "settings" ? (
          <SettingsRow
            key={label}
            title={label}
            control={{
              kind: "custom",
              node: (
                <span
                  aria-hidden="true"
                  {...stylex.props(styles.skeleton, styles.skeletonControl)}
                />
              ),
            }}
          />
        ) : (
          <div key={label} {...stylex.props(styles.label)}>
            <Text tone="muted">{label}</Text>
            <span aria-hidden="true" {...stylex.props(styles.skeleton)} />
          </div>
        ),
      )}
    </div>
  )
}

export function FormActions({
  children,
  presentation = "form",
}: {
  readonly children: ReactNode
  readonly presentation?: "form" | "settings"
}) {
  return (
    <div
      {...stylex.props(
        styles.actions,
        presentation === "settings" && styles.settingsActions,
      )}
    >
      {children}
    </div>
  )
}

export function IdentityRow({ children }: { readonly children: ReactNode }) {
  return <div {...stylex.props(styles.identityRow)}>{children}</div>
}

export function ProfileName({
  name,
  editing,
  onEdit,
  onCancel,
  onSave,
  compact = false,
}: {
  readonly name: string
  readonly editing: boolean
  readonly onEdit: () => void
  readonly onCancel: () => void
  readonly onSave: (name: string) => void
  readonly compact?: boolean
}) {
  const cancelled = useRef(false)
  const focus = useCallback((input: HTMLInputElement | null) => {
    if (input === null) return
    cancelled.current = false
    input.focus()
    input.select()
  }, [])
  return editing ? (
    <input
      ref={focus}
      {...stylex.props(
        styles.profileName,
        compact && styles.profileNameCompact,
        styles.profileNameInput,
      )}
      aria-label="Space name"
      defaultValue={name}
      onBlur={(event) => {
        if (!cancelled.current) onSave(event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === "Enter") {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === "Escape") {
          event.preventDefault()
          cancelled.current = true
          onCancel()
        }
      }}
    />
  ) : (
    <button
      type="button"
      {...stylex.props(
        styles.profileName,
        compact && styles.profileNameCompact,
        styles.profileNameButton,
      )}
      aria-label={`Edit name: ${name}`}
      onClick={onEdit}
    >
      {name}
    </button>
  )
}

export function AvatarInput({
  label,
  name,
  src,
  disabled,
  onFileChange,
  onClear,
  onEditName,
  presentation = "form",
  compact = false,
}: {
  readonly label: string
  readonly name: string
  readonly src?: string
  readonly disabled?: boolean
  readonly onFileChange: (file: File) => void
  readonly onClear?: () => void
  readonly onEditName?: () => void
  readonly presentation?: "form" | "settings" | "identity" | "profile" | "chip"
  readonly compact?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const profileAvatarSize = compact ? "profileCompact" : "profile"
  const profileEditIconSize = compact ? 16 : 20
  const control = (
    <div
      {...stylex.props(
        styles.avatarField,
        presentation === "settings" && styles.settingsAvatarField,
        presentation === "identity" && styles.identityAvatarField,
        presentation === "profile" && styles.profileAvatarField,
        presentation === "chip" && styles.chipAvatarField,
      )}
    >
      {presentation === "profile" && onEditName ? (
        <PopupMenu
          label="Edit profile"
          triggerIcon="edit"
          presentation="profile"
          disabled={disabled}
          triggerContent={
            <>
              <Avatar name={name} src={src} size={profileAvatarSize} />
              <span
                {...stylex.props(
                  styles.avatarEdit,
                  styles.profileAvatarEdit,
                  compact && styles.profileAvatarEditCompact,
                )}
                aria-hidden="true"
              >
                <svg
                  width={profileEditIconSize}
                  height={profileEditIconSize}
                  viewBox="0 0 16 16"
                  fill="none"
                >
                  <path
                    d="m10.5 2.5 3 3M3 10l7.5-7.5a1.4 1.4 0 0 1 2 2L5 12H3v-2Z"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </>
          }
          items={[
            {
              id: "avatar",
              label: "Change avatar",
              icon: "person",
              onPress: () => input.current?.click(),
            },
            {
              id: "name",
              label: "Edit name",
              icon: "edit",
              onPress: onEditName,
            },
          ]}
        />
      ) : (
        <button
          type="button"
          aria-label={`Edit ${label.toLowerCase()}`}
          disabled={disabled}
          {...stylex.props(styles.avatarButton)}
          onClick={() => input.current?.click()}
        >
          <Avatar
            name={name}
            src={src}
            size={
              presentation === "settings" || presentation === "chip"
                ? "navigation"
                : presentation === "profile"
                  ? profileAvatarSize
                  : presentation === "identity"
                    ? "identity"
                    : "large"
            }
          />
          <span
            {...stylex.props(
              styles.avatarEdit,
              presentation === "identity" && styles.identityAvatarEdit,
              presentation === "profile" && styles.profileAvatarEdit,
              presentation === "profile" &&
                compact &&
                styles.profileAvatarEditCompact,
            )}
            aria-hidden="true"
          >
            <svg
              width={presentation === "profile" ? profileEditIconSize : 12}
              height={presentation === "profile" ? profileEditIconSize : 12}
              viewBox="0 0 16 16"
              fill="none"
            >
              <path
                d="m10.5 2.5 3 3M3 10l7.5-7.5a1.4 1.4 0 0 1 2 2L5 12H3v-2Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </button>
      )}
      <input
        ref={input}
        type="file"
        hidden
        aria-label={label}
        accept="image/png,image/jpeg,image/webp,image/gif"
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ""
          if (file) onFileChange(file)
        }}
      />
      {presentation !== "identity" &&
      presentation !== "profile" &&
      presentation !== "chip" ? (
        <Button
          onPress={() => input.current?.click()}
          disabled={disabled}
          variant={presentation === "settings" ? "native" : "outline"}
        >
          {presentation === "settings" ? "Edit" : "Edit avatar"}
        </Button>
      ) : null}
      {src &&
      onClear &&
      presentation !== "chip" &&
      !(presentation === "profile" && onEditName) ? (
        <Button onPress={onClear} disabled={disabled} variant="ghost">
          Remove
        </Button>
      ) : null}
    </div>
  )
  return presentation === "settings" ? (
    <SettingsRow title={label} control={{ kind: "custom", node: control }} />
  ) : (
    control
  )
}
