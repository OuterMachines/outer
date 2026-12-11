import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import { Button } from "#components/button/button"
import { ChoiceInput, TextInput } from "#components/form-field/form-field"
import { Icon } from "#components/icon/icon"
import { LockedControl } from "#components/managed-control/managed-control"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { styles as s } from "#components/network-options-group/network-options-group.stylex"
import { SettingsGroup } from "#components/settings-group/settings-group"
import { SettingsRow } from "#components/settings-row/settings-row"
import { StatusBadge } from "#components/status-badge/status-badge"
import { Text } from "#components/text/text"
import type { UiSignal } from "#internal/presentation/types"

export type NetworkOptionState =
  | "off"
  | "starting"
  | "needs_you"
  | "ready"
  | "failed"

export type NetworkOptionSettingValue = string | number | boolean

export type NetworkOptionSettingItem = {
  readonly key: string
  readonly label: string
  readonly description?: string | undefined
  readonly type: "text" | "switch" | "select" | "number"
  readonly options?:
    | ReadonlyArray<{ readonly label: string; readonly value: string }>
    | undefined
  readonly value: NetworkOptionSettingValue
}

export type NetworkOptionItem = {
  readonly id: string
  readonly label: string
  readonly image?: string | undefined
  readonly summary: string
  readonly on: boolean
  readonly locked: string | null
  readonly state: NetworkOptionState
  readonly message: string | null
  readonly link: string | null
  readonly renewBy: string | null
  readonly addresses: ReadonlyArray<{
    readonly url: string
    readonly label: string
    readonly encrypted: boolean
  }>
  readonly settings: ReadonlyArray<NetworkOptionSettingItem>
  readonly actions: ReadonlyArray<{
    readonly id: string
    readonly label: string
  }>
}

export type NetworkOptionsGroupState =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "ready"
      readonly computerName: string
      readonly options: ReadonlyArray<NetworkOptionItem>
    }

export type NetworkOptionsGroupChange =
  | { readonly kind: "switch"; readonly optionId: string; readonly on: boolean }
  | {
      readonly kind: "settings"
      readonly optionId: string
      readonly settings: Readonly<Record<string, NetworkOptionSettingValue>>
    }
  | {
      readonly kind: "action"
      readonly optionId: string
      readonly action: string
    }

const RENEW_SOON_MS = 14 * 24 * 60 * 60 * 1000

const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
})

const STATE_BADGE = {
  starting: { signal: "running", label: "Starting" },
  needs_you: { signal: "attention", label: "Waiting for you" },
  ready: { signal: "complete", label: "Ready" },
  failed: { signal: "error", label: "Failed" },
} satisfies Readonly<
  Record<
    Exclude<NetworkOptionState, "off">,
    { readonly signal: UiSignal; readonly label: string }
  >
>

const linkHost = (link: string) =>
  URL.canParse(link) ? new URL(link).host : link

const renewal = (option: NetworkOptionItem, now: number) => {
  if (option.renewBy === null || !option.on) return null
  const due = Date.parse(option.renewBy)
  if (Number.isNaN(due) || due - now > RENEW_SOON_MS) return null
  const day = dayFormat.format(new Date(due))
  return due <= now
    ? {
        tone: "critical" as const,
        text: `${option.label} lapsed on ${day}. It no longer reaches this computer until it is renewed.`,
      }
    : {
        tone: "attention" as const,
        text: `Renew ${option.label} by ${day}, or it stops reaching this computer.`,
      }
}

export function NetworkAddressMark({
  encrypted,
}: {
  readonly encrypted: boolean
}) {
  const label = encrypted ? "Encrypted" : "Not encrypted"
  return (
    <span role="img" aria-label={label} title={label} {...stylex.props(s.mark)}>
      <Icon name={encrypted ? "lock" : "link"} size={14} tone="subtle" />
    </span>
  )
}

function CopyAddress({ url }: { readonly url: string }) {
  const [copiedUrl, setCopiedUrl] = useState<string>()
  const copied = copiedUrl === url
  return (
    <Button
      size="settings"
      variant="native"
      label={`Copy ${url}`}
      onPress={() => {
        void navigator.clipboard
          ?.writeText(url)
          .then(() => setCopiedUrl(url))
          .catch(() => undefined)
      }}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

function OptionRows({
  option,
  here,
  computerName,
  busy,
  now,
  highlighted,
  onChange,
  onOpenLink,
}: {
  readonly option: NetworkOptionItem
  readonly here: boolean
  readonly computerName: string
  readonly busy: boolean
  readonly now: number
  readonly highlighted: boolean
  readonly onChange: (change: NetworkOptionsGroupChange) => void
  readonly onOpenLink: (url: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const badge = option.state === "off" ? null : STATE_BADGE[option.state]
  const renew = renewal(option, now)
  const detailId = useId()
  const [chosenOpen, setOpen] = useState<boolean>()
  const open =
    confirming ||
    (chosenOpen ??
      (option.state === "needs_you" ||
        option.state === "failed" ||
        renew !== null))
  const row = (
    <SettingsRow
      variant="page"
      highlighted={highlighted}
      disclosure={{ open, onOpenChange: setOpen, controls: detailId }}
      description={
        open || option.addresses.length === 0
          ? undefined
          : option.addresses.length === 1
            ? "1 address"
            : `${option.addresses.length} addresses`
      }
      leading={
        <PluginMark
          size={24}
          image={option.image}
          monogram={option.label.slice(0, 1)}
        />
      }
      title={option.label}
      actions={
        badge === null ? undefined : (
          <StatusBadge signal={badge.signal} label={badge.label} />
        )
      }
      control={{
        kind: "switch",
        checked: option.on,
        disabled: busy || option.locked !== null,
        onChange: (checked) => {
          if (!checked && !here) setConfirming(true)
          else onChange({ kind: "switch", optionId: option.id, on: checked })
        },
      }}
    />
  )
  const said = option.locked ?? option.message
  return (
    <>
      {option.locked === null ? (
        row
      ) : (
        <LockedControl reason={option.locked}>{row}</LockedControl>
      )}
      {open ? (
        <>
          <div id={detailId} {...stylex.props(s.detail)}>
            <Text size="caption" tone="subtle">
              {option.summary}
            </Text>
            {confirming ? (
              <>
                <Text size="caption">
                  {`Turning ${option.label} off can leave ${computerName} out of reach from here. You can turn it back on from ${computerName} itself, or from here over another way it is reached.`}
                </Text>
                <div {...stylex.props(s.buttons)}>
                  <Button
                    size="settings"
                    variant="native"
                    onPress={() => setConfirming(false)}
                  >
                    Keep it on
                  </Button>
                  <Button
                    size="settings"
                    variant="native"
                    tone="critical"
                    disabled={busy}
                    onPress={() => {
                      setConfirming(false)
                      onChange({
                        kind: "switch",
                        optionId: option.id,
                        on: false,
                      })
                    }}
                  >
                    {`Turn off ${option.label}`}
                  </Button>
                </div>
              </>
            ) : null}
            {said === null ? null : (
              <Text
                size="caption"
                tone={
                  option.locked === null && option.state === "failed"
                    ? "critical"
                    : "base"
                }
              >
                {said}
              </Text>
            )}
            {renew === null ? null : (
              <Text size="caption" tone={renew.tone}>
                {renew.text}
              </Text>
            )}
            {option.link === null &&
            !(option.on && option.actions.length > 0) ? null : (
              <div {...stylex.props(s.buttons)}>
                {option.link === null ? null : (
                  <Button
                    size="settings"
                    variant="native"
                    label={`Continue at ${linkHost(option.link)}`}
                    onPress={() => {
                      if (option.link !== null) onOpenLink(option.link)
                    }}
                  >
                    Continue
                  </Button>
                )}
                {option.on
                  ? option.actions.map((action) => (
                      <Button
                        key={action.id}
                        size="settings"
                        variant="native"
                        disabled={busy}
                        onPress={() =>
                          onChange({
                            kind: "action",
                            optionId: option.id,
                            action: action.id,
                          })
                        }
                      >
                        {action.label}
                      </Button>
                    ))
                  : null}
                {option.link === null ? null : (
                  <Text size="caption" tone="subtle">
                    {`Opens ${linkHost(option.link)}`}
                  </Text>
                )}
              </div>
            )}
          </div>
          {option.addresses.map((address) => (
            <SettingsRow
              key={address.url}
              variant="page"
              leading={<NetworkAddressMark encrypted={address.encrypted} />}
              title={address.label}
              description={address.url}
              control={{
                kind: "custom",
                node: <CopyAddress url={address.url} />,
              }}
            />
          ))}
        </>
      ) : null}
    </>
  )
}

function settingText(value: NetworkOptionSettingValue | undefined) {
  return value === undefined ? "" : String(value)
}

function OptionSettings({
  option,
  busy,
  onChange,
}: {
  readonly option: NetworkOptionItem
  readonly busy: boolean
  readonly onChange: (change: NetworkOptionsGroupChange) => void
}) {
  const [draft, setDraft] = useState<
    Readonly<Record<string, NetworkOptionSettingValue>>
  >({})
  const disabled = busy || option.locked !== null
  const set = (key: string, value: NetworkOptionSettingValue) =>
    setDraft((current) => ({ ...current, [key]: value }))
  const changed = Object.keys(draft).length > 0
  return (
    <div>
      <SettingsGroup label={`${option.label} settings`} variant="page">
        {option.settings.map((setting) => {
          const value = draft[setting.key] ?? setting.value
          switch (setting.type) {
            case "switch":
              return (
                <SettingsRow
                  key={setting.key}
                  variant="page"
                  title={setting.label}
                  description={setting.description}
                  control={{
                    kind: "switch",
                    checked: value === true,
                    disabled,
                    onChange: (checked) => set(setting.key, checked),
                  }}
                />
              )
            case "select":
              return (
                <ChoiceInput
                  key={setting.key}
                  label={setting.label}
                  description={setting.description}
                  presentation="settings-page"
                  value={settingText(value)}
                  disabled={disabled}
                  choices={setting.options ?? []}
                  onValueChange={(next) => set(setting.key, next)}
                />
              )
            default:
              return (
                <TextInput
                  key={setting.key}
                  label={setting.label}
                  description={setting.description}
                  presentation="settings-page"
                  disabled={disabled}
                  value={settingText(value)}
                  onValueChange={(next) =>
                    set(
                      setting.key,
                      setting.type === "number" &&
                        next.trim() !== "" &&
                        Number.isFinite(Number(next))
                        ? Number(next)
                        : next,
                    )
                  }
                />
              )
          }
        })}
      </SettingsGroup>
      {changed ? (
        <div {...stylex.props(s.footer)}>
          <Button
            size="settings"
            variant="ghost"
            disabled={busy}
            onPress={() => setDraft({})}
          >
            Discard
          </Button>
          <Button
            size="settings"
            variant="solid"
            disabled={disabled}
            loading={busy}
            onPress={() => {
              onChange({
                kind: "settings",
                optionId: option.id,
                settings: draft,
              })
              setDraft({})
            }}
          >
            Save
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function NetworkOptionsGroup({
  label,
  state,
  here,
  busy,
  error,
  highlighted,
  onChange,
  onOpenLink,
}: {
  readonly label: string
  readonly state: NetworkOptionsGroupState
  readonly here: boolean
  readonly busy: boolean
  readonly error?: string | undefined
  readonly highlighted?: string | undefined
  readonly onChange: (change: NetworkOptionsGroupChange) => void
  readonly onOpenLink: (url: string) => void
}) {
  const [now] = useState(() => Date.now())
  const alert =
    error === undefined ? null : (
      <div role="alert" {...stylex.props(s.message)}>
        <Text size="caption" tone="critical">
          {error}
        </Text>
      </div>
    )
  if (state.kind !== "ready")
    return (
      <SettingsGroup label={label} variant="page">
        <div
          {...stylex.props(s.message)}
          role={state.kind === "unavailable" ? "alert" : "status"}
        >
          <Text size="caption" tone="subtle">
            {state.kind === "loading"
              ? "Reading network options…"
              : state.message}
          </Text>
        </div>
        {alert}
      </SettingsGroup>
    )
  return (
    <>
      <SettingsGroup label={label} variant="page">
        {state.options.length === 0 ? (
          <div {...stylex.props(s.message)}>
            <Text size="caption" tone="subtle">
              {`${state.computerName} has no network options, so it is reached only on itself.`}
            </Text>
          </div>
        ) : (
          state.options.map((option) => (
            <OptionRows
              key={option.id}
              option={option}
              here={here}
              computerName={state.computerName}
              busy={busy}
              now={now}
              highlighted={option.id === highlighted}
              onChange={onChange}
              onOpenLink={onOpenLink}
            />
          ))
        )}
        {alert}
      </SettingsGroup>
      {state.options
        .filter((option) => option.settings.length > 0)
        .map((option) => (
          <OptionSettings
            key={option.id}
            option={option}
            busy={busy}
            onChange={onChange}
          />
        ))}
    </>
  )
}
