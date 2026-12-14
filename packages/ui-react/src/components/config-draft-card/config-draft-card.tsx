import * as stylex from "@stylexjs/stylex"
import { CardPagerHeading } from "#components/card-pager/card-pager"
import { useRef, useState, type ReactNode } from "react"
import { styles } from "#components/config-draft-card/config-draft-card.stylex"
import { styles as question } from "#components/question-card/question-card.stylex"
import { useInDockedCard } from "#internal/presentation/docked-card"
import { Icon } from "#components/icon/icon"
import { SecretInput } from "#components/secret-input/secret-input"
import { RunningIcon } from "#icons/running/running"
import { QrCode } from "#components/qr-code/qr-code"
import { ColorSwatchPicker } from "#components/color-swatch-picker/color-swatch-picker"
import {
  UploadSource,
  type UploadSourceState,
} from "#components/upload-source/upload-source"
import {
  PickerButton,
  type SettingsPickerGroup,
} from "#components/settings-picker/settings-picker"

export type ConfigDraftCardOption = {
  readonly value: string
  readonly label: string
  readonly description?: string
  readonly detail?: string
  readonly groupId?: string
}

export type ConfigDraftCardSwatch = {
  readonly id: string
  readonly label: string
  readonly value: string
}

export type ConfigDraftCardField =
  | {
      readonly kind: "text" | "secret"
      readonly id: string
      readonly label: string
      readonly value: string
      readonly required?: boolean
      readonly placeholder?: string | undefined
      readonly description?: string | undefined
      readonly proposed?: boolean
      readonly matches?: string | undefined
      readonly issue?: string | undefined
      readonly browse?:
        | { readonly label: string; readonly busy: boolean }
        | undefined
    }
  | {
      readonly kind: "choice"
      readonly id: string
      readonly label: string
      readonly value: string
      readonly options: ReadonlyArray<ConfigDraftCardOption>
      readonly groups?: ReadonlyArray<SettingsPickerGroup> | undefined
      readonly required?: boolean
      readonly proposed?: boolean
    }
  | {
      readonly kind: "image"
      readonly id: string
      readonly label: string
      readonly value: string
      readonly name: string
      readonly required?: boolean
      readonly proposed?: boolean
    }
  | {
      readonly kind: "choices"
      readonly id: string
      readonly label: string
      readonly value: ReadonlyArray<string>
      readonly options: ReadonlyArray<ConfigDraftCardOption>
      readonly required?: boolean
      readonly proposed?: boolean
    }
  | {
      readonly kind: "file"
      readonly id: string
      readonly label: string
      readonly value: string
      readonly required?: boolean
      readonly proposed?: boolean
    }
  | {
      readonly kind: "upload"
      readonly id: string
      readonly label: string
      readonly state: UploadSourceState
      readonly folders: boolean
      readonly required?: boolean
      readonly proposed?: boolean
    }
  | {
      readonly kind: "color"
      readonly id: string
      readonly label: string
      readonly value: string
      readonly fallback?: string
      readonly options: ReadonlyArray<ConfigDraftCardSwatch>
      readonly required?: boolean
      readonly proposed?: boolean
    }

export type ConfigDraftCardState =
  | { readonly kind: "editing" }
  | { readonly kind: "loading" }
  | { readonly kind: "pending"; readonly decision: "submit" | "discard" }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "applied"
      readonly summary: string
      readonly progress?: "preparing" | "failed"
    }
  | { readonly kind: "discarded" }

const fieldMarker = (index: number, markers: "options" | "steps") =>
  markers === "options" ? String.fromCharCode(65 + index) : String(index + 1)

const listOf = (labels: ReadonlyArray<string>) => labels.join(", ")

const fieldMissing = (field: ConfigDraftCardField) =>
  field.kind === "upload"
    ? field.required === true &&
      (field.state.kind === "empty" || field.state.kind === "reading")
    : (field.kind === "text" && field.issue !== undefined) ||
      (field.kind === "text" &&
        field.matches !== undefined &&
        field.value.trim() !== field.matches) ||
      (field.required === true &&
        (field.kind === "choices"
          ? field.value.length === 0
          : field.value.trim() === ""))

export function ConfigDraftCard({
  title,
  note,
  fields,
  submitLabel,
  markers = "steps",
  tone = "default",
  state,
  error,
  docked,
  lead,
  children,
  onChange,
  onImageChange,
  onFileChange,
  onBrowse,
  onUploadFiles,
  onUploadDrop,
  onUploadStop,
  onSubmit,
  onDiscard,
}: {
  readonly title: string
  readonly note?: string | undefined
  readonly fields: ReadonlyArray<ConfigDraftCardField>
  readonly submitLabel: string
  readonly markers?: "options" | "steps"
  readonly tone?: "default" | "danger"
  readonly state: ConfigDraftCardState
  readonly error?: string | undefined
  /** Renders flush inside a Unified Card message footer without outer chrome. */
  readonly docked?: boolean
  readonly lead?: ReactNode
  readonly children?: ReactNode
  readonly onChange: (id: string, value: string | ReadonlyArray<string>) => void
  readonly onImageChange?: (id: string, file: File) => void
  readonly onFileChange?: (id: string, file: File) => void
  readonly onBrowse?: (id: string) => void
  readonly onUploadFiles?: (id: string, files: ReadonlyArray<File>) => void
  readonly onUploadDrop?: (id: string, transfer: DataTransfer) => void
  readonly onUploadStop?: (id: string) => void
  readonly onSubmit: () => void
  readonly onDiscard: () => void
}) {
  const inDockedCard = useInDockedCard()
  const isDocked = docked ?? inDockedCard
  const prompt = note ?? title
  if (state.kind === "applied" || state.kind === "discarded") {
    const progress = state.kind === "applied" ? state.progress : undefined
    const done = state.kind === "applied" && progress === undefined
    return (
      <section
        {...stylex.props(question.card, isDocked && question.dockedCard)}
        aria-label={title}
        data-outer-card="receipt"
        data-outer-card-docked={isDocked ? "" : undefined}
      >
        <CardPagerHeading>
          <p {...stylex.props(question.question)}>{prompt}</p>
        </CardPagerHeading>
        <div
          role={progress === undefined ? undefined : "status"}
          aria-busy={progress === "preparing" || undefined}
          {...stylex.props(
            question.row,
            question.settledRow,
            state.kind === "applied" &&
              progress !== "failed" &&
              question.chosenRow,
            state.kind === "discarded" && question.dimmed,
          )}
        >
          <span
            aria-hidden="true"
            {...stylex.props(question.badge, done && question.chosenBadge)}
          >
            <Icon
              name={
                progress === "preparing"
                  ? "running"
                  : progress === "failed"
                    ? "alert"
                    : done
                      ? "check"
                      : "close"
              }
              size={16}
              tone="inherit"
            />
          </span>
          <span {...stylex.props(question.copy)}>
            <span {...stylex.props(question.label)}>
              {state.kind === "applied" ? state.summary : `${title}: cancelled`}
            </span>
          </span>
        </div>
      </section>
    )
  }
  const locked = state.kind !== "editing"
  const needed = fields.filter(fieldMissing).map((field) => field.label)
  const missing = needed.length > 0
  const sending =
    state.kind === "pending"
      ? state.decision
      : state.kind === "waiting"
        ? "submit"
        : undefined
  return (
    <section
      {...stylex.props(question.card, isDocked && question.dockedCard)}
      aria-label={title}
      aria-busy={locked || undefined}
      data-outer-card="form"
      data-outer-card-docked={isDocked ? "" : undefined}
    >
      <CardPagerHeading>
        <p {...stylex.props(question.question)}>{prompt}</p>
      </CardPagerHeading>
      {lead}
      <form
        aria-label={title}
        noValidate
        {...stylex.props(question.list)}
        onSubmit={(event) => {
          event.preventDefault()
          if (!locked && !missing) onSubmit()
        }}
      >
        {fields.map((field, index) => (
          <ConfigDraftCardRow
            key={field.id}
            step={fieldMarker(index, markers)}
            field={field}
            disabled={locked}
            onChange={(value) => onChange(field.id, value)}
            onImageChange={(file) => onImageChange?.(field.id, file)}
            onFileChange={(file) => onFileChange?.(field.id, file)}
            onBrowse={() => onBrowse?.(field.id)}
            onUploadFiles={(files) => onUploadFiles?.(field.id, files)}
            onUploadDrop={(transfer) => onUploadDrop?.(field.id, transfer)}
            onUploadStop={() => onUploadStop?.(field.id)}
          />
        ))}
        <div {...stylex.props(styles.footer)}>
          {error !== undefined ||
          state.kind === "loading" ||
          (state.kind === "editing" && missing) ||
          children !== undefined ? (
            <span {...stylex.props(styles.status, styles.statusShown)}>
              {error === undefined ? (
                state.kind === "loading" ? (
                  <span role="status">Loading…</span>
                ) : state.kind === "editing" && missing ? (
                  <span>Still needed: {listOf(needed)}</span>
                ) : null
              ) : (
                <span role="alert" {...stylex.props(styles.error)}>
                  {error}
                </span>
              )}
              {children}
            </span>
          ) : null}
          <div {...stylex.props(styles.actions)}>
            <button
              type="button"
              disabled={locked && state.kind !== "waiting"}
              aria-busy={sending === "discard" || undefined}
              onClick={onDiscard}
              {...stylex.props(
                styles.discard,
                sending === "discard" && styles.sending,
              )}
            >
              <SendingLabel sending={sending === "discard"}>
                Cancel
              </SendingLabel>
            </button>
            <button
              type="submit"
              disabled={locked || missing}
              aria-busy={sending === "submit" || undefined}
              {...stylex.props(
                styles.submit,
                tone === "danger" && styles.dangerSubmit,
                sending === "submit" && styles.sending,
              )}
            >
              <SendingLabel sending={sending === "submit"}>
                {submitLabel}
              </SendingLabel>
            </button>
          </div>
        </div>
      </form>
    </section>
  )
}

function SendingLabel({
  sending,
  children,
}: {
  readonly sending: boolean
  readonly children: ReactNode
}) {
  if (!sending) return children
  return (
    <>
      <span {...stylex.props(styles.sendingLabel)}>{children}</span>
      <span {...stylex.props(styles.spinner)}>
        <RunningIcon size={14} tone="inherit" />
      </span>
    </>
  )
}

export function ConfigDraftCardGuide({
  children,
}: {
  readonly children: ReactNode
}) {
  return <div {...stylex.props(styles.guide)}>{children}</div>
}

export function ConfigDraftCardNotice({
  children,
}: {
  readonly children: ReactNode
}) {
  return (
    <div {...stylex.props(question.list, styles.lead)}>
      <div role="note" {...stylex.props(question.row, question.settledRow)}>
        <span aria-hidden="true" {...stylex.props(question.badge)}>
          <Icon name="alert" size={16} tone="inherit" />
        </span>
        <span {...stylex.props(question.copy)}>
          <span {...stylex.props(question.description)}>{children}</span>
        </span>
      </div>
    </div>
  )
}

export function ConfigDraftCardProgress({
  label,
  description,
}: {
  readonly label: string
  readonly description?: string | null | undefined
}) {
  return (
    <div {...stylex.props(question.list, styles.lead)}>
      <div
        role="status"
        aria-busy="true"
        {...stylex.props(question.row, question.settledRow)}
      >
        <span aria-hidden="true" {...stylex.props(question.badge)}>
          <Icon name="running" size={16} tone="inherit" />
        </span>
        <span {...stylex.props(question.copy)}>
          <span {...stylex.props(question.label)}>{label}</span>
          {description === null || description === undefined ? null : (
            <span {...stylex.props(question.description)}>{description}</span>
          )}
        </span>
      </div>
    </div>
  )
}

export type ConfigDraftCardPairingRoute = {
  readonly id: string
  readonly label: string
  readonly code: string
  readonly address: string
  readonly link: string
  readonly appLink?: string | null
}

function CopyRow({
  icon,
  label,
  value,
  large = false,
}: {
  readonly icon: "copy" | "link" | "lock" | "phone"
  readonly label: string
  readonly value: string
  readonly large?: boolean
}) {
  const [copiedValue, setCopiedValue] = useState<string>()
  const copied = copiedValue === value
  return (
    <button
      type="button"
      aria-label={`Copy ${label.toLowerCase()}`}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopiedValue(value))
          .catch(() => undefined)
      }}
      {...stylex.props(question.row)}
    >
      <span aria-hidden="true" {...stylex.props(question.badge)}>
        <Icon name={copied ? "check" : icon} size={16} tone="inherit" />
      </span>
      <span {...stylex.props(question.copy)}>
        <span {...stylex.props(styles.fieldLabel)}>{label}</span>
        <span
          {...stylex.props(
            question.label,
            large ? styles.pairingCode : styles.pairingValue,
          )}
          aria-label={large ? "Pairing code" : undefined}
        >
          {value}
        </span>
      </span>
      <span {...stylex.props(styles.copyHint)}>
        {copied ? "Copied" : "Copy"}
      </span>
    </button>
  )
}

function NoteRow({
  icon,
  chosen = false,
  children,
}: {
  readonly icon: "alert" | "check" | "running" | "computers"
  readonly chosen?: boolean
  readonly children: ReactNode
}) {
  return (
    <div
      role="status"
      {...stylex.props(
        question.row,
        question.settledRow,
        chosen && question.chosenRow,
      )}
    >
      <span
        aria-hidden="true"
        {...stylex.props(question.badge, chosen && question.chosenBadge)}
      >
        <Icon name={icon} size={16} tone="inherit" />
      </span>
      <span {...stylex.props(question.copy)}>
        <span {...stylex.props(chosen ? question.label : question.description)}>
          {children}
        </span>
      </span>
    </div>
  )
}

export function ConfigDraftCardPairing({
  kind,
  kinds,
  onKindChange,
  shown,
  onShow,
  code,
  added,
  routes,
  routeLabel,
  qrLabel,
  steps,
  expiry,
  unavailable,
  issuer = null,
  disabled,
}: {
  readonly kind: string
  readonly kinds: ReadonlyArray<ConfigDraftCardOption>
  readonly onKindChange: (kind: string) => void
  readonly shown: boolean
  readonly onShow: () => void
  readonly code: string | null
  readonly added: string | null
  readonly routes: ReadonlyArray<ConfigDraftCardPairingRoute>
  readonly routeLabel: string
  readonly qrLabel: string | null
  readonly steps: ReadonlyArray<string>
  readonly expiry: string
  readonly unavailable: string
  readonly issuer?: string | null
  readonly disabled: boolean
}) {
  const [chosen, setChosen] = useState<string>()
  const route = routes.find((candidate) => candidate.id === chosen) ?? routes[0]
  const pairing = (() => {
    if (added !== null)
      return (
        <NoteRow icon="check" chosen>
          {`Added: ${added}`}
        </NoteRow>
      )
    if (!shown)
      return (
        <button
          type="button"
          disabled={disabled}
          onClick={onShow}
          {...stylex.props(question.row)}
        >
          <span aria-hidden="true" {...stylex.props(question.badge)}>
            <Icon name="lock" size={16} tone="inherit" />
          </span>
          <span {...stylex.props(question.copy)}>
            <span {...stylex.props(question.label)}>Show code</span>
            <span {...stylex.props(question.description)}>
              Makes a one-time code for the new device.
            </span>
          </span>
        </button>
      )
    if (route === undefined)
      return <NoteRow icon="alert">{unavailable}</NoteRow>
    if (code === null) return <NoteRow icon="running">Making a code…</NoteRow>
    return (
      <>
        {issuer === null ? null : <NoteRow icon="computers">{issuer}</NoteRow>}
        {routes.length < 2 ? null : (
          <PickerButton
            label={routeLabel}
            presentation="row"
            options={routes.map((candidate) => ({
              value: candidate.id,
              label: candidate.label,
            }))}
            value={route.id}
            onChange={setChosen}
            row={{
              xstyle: question.row,
              content: (summary) => (
                <PickerRowContent
                  icon={<Icon name="computers" size={16} tone="inherit" />}
                  label={routeLabel}
                  summary={summary}
                />
              ),
            }}
          />
        )}
        <div {...stylex.props(question.row, question.settledRow)}>
          {qrLabel === null ? (
            <span aria-hidden="true" {...stylex.props(question.badge)}>
              <Icon name="laptop" size={16} tone="inherit" />
            </span>
          ) : (
            <span {...stylex.props(styles.code)}>
              <QrCode value={route.code} label={qrLabel} size={112} />
            </span>
          )}
          <ol {...stylex.props(question.copy, styles.steps)}>
            {steps.map((step) => (
              <li key={step} {...stylex.props(question.description)}>
                {step}
              </li>
            ))}
          </ol>
        </div>
        <CopyRow icon="lock" label="Code" value={code} large />
        <CopyRow
          key={`address-${route.address}`}
          icon="copy"
          label="Address"
          value={route.address}
        />
        <CopyRow
          key={`link-${route.link}`}
          icon="link"
          label="Link"
          value={route.link}
        />
        {route.appLink === undefined ||
        route.appLink === null ||
        route.appLink === route.link ? null : (
          <CopyRow
            key={`app-${route.appLink}`}
            icon="phone"
            label="App link"
            value={route.appLink}
          />
        )}
        <NoteRow icon="alert">{expiry}</NoteRow>
      </>
    )
  })()
  return (
    <div {...stylex.props(question.list, styles.lead)}>
      <PickerButton
        label="Device"
        presentation="row"
        options={kinds}
        value={kind}
        disabled={disabled}
        onChange={onKindChange}
        row={{
          xstyle: [question.row, disabled && question.settledRow],
          content: (summary) => (
            <PickerRowContent
              icon={
                <Icon
                  name={kind === "computer" ? "laptop" : "phone"}
                  size={16}
                  tone="inherit"
                />
              }
              label="Device"
              summary={summary}
            />
          ),
        }}
      />
      {pairing}
    </div>
  )
}

function PickerRowContent({
  icon,
  label,
  summary,
}: {
  readonly icon: ReactNode
  readonly label: string
  readonly summary: ReactNode
}) {
  return (
    <>
      <span aria-hidden="true" {...stylex.props(question.badge)}>
        {icon}
      </span>
      <span {...stylex.props(question.copy)}>
        <span {...stylex.props(styles.fieldLabel)}>{label}</span>
        <span {...stylex.props(question.input, styles.pickerValue)}>
          {summary}
        </span>
      </span>
      <span aria-hidden="true" {...stylex.props(styles.chevron)}>
        <Icon name="chevron-down" size={14} tone="inherit" />
      </span>
    </>
  )
}

function FieldLabel({
  label,
  proposed,
}: {
  readonly label: string
  readonly proposed: boolean
}) {
  return (
    <span {...stylex.props(question.labelLine)}>
      <span {...stylex.props(styles.fieldLabel)}>{label}</span>
      {proposed ? (
        <span {...stylex.props(question.recommended)}>Suggested</span>
      ) : null}
    </span>
  )
}

function ConfigDraftCardRow({
  step,
  field,
  disabled,
  onChange,
  onImageChange,
  onFileChange,
  onBrowse,
  onUploadFiles,
  onUploadDrop,
  onUploadStop,
}: {
  readonly step: string
  readonly field: ConfigDraftCardField
  readonly disabled: boolean
  readonly onChange: (value: string | ReadonlyArray<string>) => void
  readonly onImageChange: (file: File) => void
  readonly onFileChange: (file: File) => void
  readonly onBrowse: () => void
  readonly onUploadFiles: (files: ReadonlyArray<File>) => void
  readonly onUploadDrop: (transfer: DataTransfer) => void
  readonly onUploadStop: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const badge = (
    <span aria-hidden="true" {...stylex.props(question.badge)}>
      {step}
    </span>
  )
  const label = (
    <FieldLabel label={field.label} proposed={field.proposed === true} />
  )
  switch (field.kind) {
    case "text":
    case "secret":
      return (
        <label
          {...stylex.props(
            question.row,
            question.ownRow,
            disabled && question.settledRow,
          )}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            {field.kind === "secret" ? (
              <SecretInput
                label={field.label}
                xstyle={question.input}
                aria-label={field.label}
                value={field.value}
                placeholder={
                  field.placeholder ?? "Typed here, never shown to the agent"
                }
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => onChange(event.currentTarget.value)}
              />
            ) : (
              <input
                {...stylex.props(question.input)}
                aria-label={field.label}
                type="text"
                value={field.value}
                placeholder={field.placeholder ?? field.label}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => onChange(event.currentTarget.value)}
              />
            )}
            {field.description === undefined ? null : (
              <span {...stylex.props(question.description)}>
                {field.description}
              </span>
            )}
          </span>
          {field.kind === "text" && field.browse !== undefined ? (
            <button
              type="button"
              disabled={disabled || field.browse.busy}
              aria-busy={field.browse.busy || undefined}
              onClick={(event) => {
                event.preventDefault()
                onBrowse()
              }}
              {...stylex.props(styles.browse)}
            >
              {field.browse.label}
            </button>
          ) : null}
        </label>
      )
    case "choice":
      return (
        <PickerButton
          label={field.label}
          presentation="row"
          {...(field.groups === undefined ? {} : { groups: field.groups })}
          options={field.options}
          value={field.value === "" ? undefined : field.value}
          placeholder={
            field.options.length === 0 ? "Nothing to choose" : "Choose…"
          }
          {...(field.groups === undefined
            ? {}
            : { unavailableLabel: "Unavailable model" })}
          disabled={disabled || field.options.length === 0}
          onChange={onChange}
          row={{
            xstyle: [question.row, disabled && question.settledRow],
            content: (summary) => (
              <>
                {badge}
                <span {...stylex.props(question.copy)}>
                  {label}
                  <span
                    {...stylex.props(
                      question.input,
                      styles.pickerValue,
                      field.value === "" && styles.unset,
                    )}
                  >
                    {summary}
                  </span>
                </span>
                <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                  <Icon name="chevron-down" size={14} tone="inherit" />
                </span>
              </>
            ),
          }}
        />
      )
    case "choices":
      return (
        <div
          role="group"
          aria-label={field.label}
          {...stylex.props(question.row, question.settledRow)}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            <span {...stylex.props(styles.chips)}>
              {field.options.length === 0 ? (
                <span {...stylex.props(question.description)}>
                  Nothing to choose
                </span>
              ) : null}
              {field.options.map((option) => {
                const chosen = field.value.includes(option.value)
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={chosen}
                    disabled={disabled}
                    onClick={() =>
                      onChange(
                        chosen
                          ? field.value.filter(
                              (value) => value !== option.value,
                            )
                          : [...field.value, option.value],
                      )
                    }
                    {...stylex.props(styles.chip, chosen && styles.chipOn)}
                  >
                    {option.label}
                  </button>
                )
              })}
            </span>
          </span>
        </div>
      )
    case "color":
      return (
        <div
          role="group"
          aria-label={field.label}
          {...stylex.props(question.row, question.settledRow)}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            <ColorSwatchPicker
              label={field.label}
              options={field.options}
              value={field.value === "" ? field.fallback : field.value}
              disabled={disabled}
              onChange={onChange}
            />
          </span>
        </div>
      )
    case "image":
      return (
        <button
          type="button"
          aria-label={`Choose ${field.label.toLowerCase()}`}
          disabled={disabled}
          onClick={() => picker.current?.click()}
          {...stylex.props(question.row, disabled && question.settledRow)}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            <span {...stylex.props(question.description)}>
              {field.value === "" ? "Choose an image" : "Choose another image"}
            </span>
          </span>
          {field.value === "" ? (
            <span aria-hidden="true" {...stylex.props(styles.thumbnail)}>
              {field.name.slice(0, 1).toUpperCase()}
            </span>
          ) : (
            <img alt="" src={field.value} {...stylex.props(styles.thumbnail)} />
          )}
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={field.label}
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (file) onImageChange(file)
            }}
          />
        </button>
      )
    case "upload":
      return (
        <div
          {...stylex.props(
            question.row,
            question.ownRow,
            disabled && field.state.kind !== "sending" && question.settledRow,
          )}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            <UploadSource
              label={field.label}
              state={field.state}
              folders={field.folders}
              disabled={disabled}
              onFiles={onUploadFiles}
              onDrop={onUploadDrop}
              onStop={onUploadStop}
            />
          </span>
        </div>
      )
    case "file":
      return (
        <button
          type="button"
          aria-label={`Choose ${field.label.toLowerCase()}`}
          disabled={disabled}
          onClick={() => picker.current?.click()}
          {...stylex.props(question.row, disabled && question.settledRow)}
        >
          {badge}
          <span {...stylex.props(question.copy)}>
            {label}
            <span {...stylex.props(question.description)}>
              {field.value === "" ? "Choose a file" : field.value}
            </span>
          </span>
          <span aria-hidden="true" {...stylex.props(styles.chevron)}>
            <Icon name="file" size={14} tone="inherit" />
          </span>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={field.label}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (file) onFileChange(file)
            }}
          />
        </button>
      )
  }
  return field satisfies never
}

export function ConfigDraftCardSetupStep({
  label,
  description,
  disabled,
  onOpen,
  picture,
}: {
  readonly label: string
  readonly description?: string | null | undefined
  readonly disabled: boolean
  readonly onOpen: () => void
  readonly picture?:
    | {
        readonly src: string
        readonly label: string
        readonly fileName: string
      }
    | undefined
}) {
  return (
    <div {...stylex.props(question.list, styles.lead)}>
      <button
        type="button"
        disabled={disabled}
        onClick={onOpen}
        {...stylex.props(question.row)}
      >
        <span aria-hidden="true" {...stylex.props(question.badge)}>
          <Icon name="external" size={16} tone="inherit" />
        </span>
        <span {...stylex.props(question.copy)}>
          <span {...stylex.props(question.label)}>{label}</span>
          {description === null || description === undefined ? null : (
            <span {...stylex.props(question.description)}>{description}</span>
          )}
        </span>
      </button>
      {picture === undefined ||
      !isSafeDownloadPictureSrc(picture.src) ? null : (
        <a
          href={picture.src}
          download={picture.fileName}
          rel="noopener noreferrer"
          {...stylex.props(question.row)}
        >
          <img
            src={picture.src}
            alt=""
            aria-hidden="true"
            {...stylex.props(question.badge, styles.picture)}
          />
          <span {...stylex.props(question.copy)}>
            <span {...stylex.props(question.label)}>{picture.label}</span>
          </span>
        </a>
      )}
    </div>
  )
}

const SAFE_RASTER_DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/u

function isSafeDownloadPictureSrc(src: string): boolean {
  if (SAFE_RASTER_DATA_IMAGE_PATTERN.test(src)) return true
  if (!URL.canParse(src)) return false
  const parsed = new URL(src)
  return (
    parsed.protocol === "https:" ||
    parsed.protocol === "http:" ||
    parsed.protocol === "blob:"
  )
}
