import { styles as s0 } from "#components/settings-row/settings-row.stylex"
import * as stylex from "@stylexjs/stylex"
import { Schema } from "effect"
import { type ReactNode, useCallback, useContext, useState } from "react"
import { SettingsVariantContext } from "#components/settings-group/settings-variant"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export type SettingsRowDisclosure = {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly controls?: string | undefined
}

export type SettingsRowControl =
  | { readonly kind: "navigate" }
  | { readonly kind: "value"; readonly value: string }
  | { readonly kind: "custom"; readonly node: ReactNode }
  | {
      readonly kind: "number"
      readonly value: number
      readonly min: number
      readonly max: number
      readonly step: number
      readonly unit?: string
      readonly onChange: (value: number) => void
    }
  | {
      readonly kind: "select"
      readonly value: string
      readonly onPress: () => void
    }
  | {
      readonly kind: "switch" | "checkbox"
      readonly checked: boolean
      readonly disabled?: boolean
      readonly onChange: (checked: boolean) => void
    }

function SettingsNumberControl({
  title,
  control,
  page,
}: {
  readonly title: string
  readonly control: Extract<SettingsRowControl, { readonly kind: "number" }>
  readonly page: boolean
}) {
  const [draft, setDraft] = useState<string>()
  const isValid = Schema.is(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isBetween({ minimum: control.min, maximum: control.max }),
      Schema.makeFilter((value) =>
        Number.isInteger((value - control.min) / control.step),
      ),
    ),
  )
  return (
    <label
      {...stylex.props(
        s0.select,
        page && s0.pageSelect,
        page && s0.pageNumber,
        s0.numberControl,
      )}
    >
      <input
        {...stylex.props(s0.numberInput)}
        type="number"
        aria-label={title}
        min={control.min}
        max={control.max}
        step={control.step}
        value={draft ?? String(control.value)}
        onChange={(event) => {
          setDraft(event.currentTarget.value)
          const value = event.currentTarget.valueAsNumber
          if (isValid(value) && value !== control.value) {
            control.onChange(value)
          }
        }}
        onBlur={() => setDraft(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur()
          }
        }}
      />
      {control.unit === undefined ? null : (
        <Text size={page ? "micro" : "tiny"} tone="muted">
          {control.unit}
        </Text>
      )}
    </label>
  )
}

export function SettingsRow({
  title,
  description,
  control,
  onPress,
  variant: chosenVariant,
  highlighted = false,
  leading,
  actions,
  disclosure,
  footer,
  wrapDescription = false,
}: {
  readonly title: string
  readonly description?: string
  readonly wrapDescription?: boolean
  readonly control: SettingsRowControl
  readonly leading?: ReactNode
  readonly actions?: ReactNode
  readonly footer?: ReactNode
  readonly onPress?: () => void
  readonly variant?: "panel" | "page"
  readonly highlighted?: boolean
  readonly disclosure?: SettingsRowDisclosure
}) {
  const surround = useContext(SettingsVariantContext)
  const page = (chosenVariant ?? surround) === "page"
  const reveal = useCallback(
    (element: HTMLElement | null) => {
      if (element !== null && highlighted) {
        element.scrollIntoView?.({ block: "center" })
      }
    },
    [highlighted],
  )
  const copy = (
    <span
      {...stylex.props(
        s0.copy,
        page && s0.pageCopy,
        wrapDescription && page && s0.pageWrappingCopy,
      )}
    >
      <Text
        size={page ? "label" : "micro"}
        truncate={wrapDescription ? false : page ? "wide" : true}
      >
        {title}
      </Text>
      {description === undefined ? null : (
        <Text
          size={page ? "micro" : "tiny"}
          tone="subtle"
          truncate={wrapDescription ? false : page ? "wide" : true}
        >
          {description}
        </Text>
      )}
    </span>
  )
  if (control.kind === "navigate") {
    return (
      <button
        {...stylex.props(
          s0.row,
          s0.pressable,
          page && s0.pageRow,
          highlighted && s0.highlighted,
        )}
        ref={reveal}
        type="button"
        data-outer-settings-highlighted={highlighted ? "" : undefined}
        onClick={onPress}
      >
        {leading}
        {copy}
        <Icon name="chevron" size={12} tone="subtle" />
      </button>
    )
  }
  const rowContent = (
    <div
      {...stylex.props(
        s0.row,
        page && s0.pageRow,
        wrapDescription && s0.wrapping,
        wrapDescription && page && s0.pageWrapping,
        footer !== undefined && s0.noDivider,
        footer === undefined && highlighted && s0.highlighted,
      )}
      ref={footer === undefined ? reveal : undefined}
      data-outer-settings-highlighted={
        footer === undefined && highlighted ? "" : undefined
      }
    >
      {disclosure === undefined ? (
        <>
          {leading}
          {copy}
        </>
      ) : (
        <button
          {...stylex.props(s0.toggle, page && s0.pageToggle)}
          type="button"
          aria-expanded={disclosure.open}
          aria-controls={disclosure.open ? disclosure.controls : undefined}
          onClick={() => disclosure.onOpenChange(!disclosure.open)}
        >
          <span
            {...stylex.props(s0.chevron, disclosure.open && s0.chevronOpen)}
          >
            <Icon name="chevron" size={12} tone="subtle" />
          </span>
          {leading}
          {copy}
        </button>
      )}
      {actions === undefined ? null : (
        <span {...stylex.props(s0.custom)}>{actions}</span>
      )}
      {control.kind === "custom" ? (
        <span {...stylex.props(s0.custom)}>{control.node}</span>
      ) : control.kind === "number" ? (
        <SettingsNumberControl title={title} control={control} page={page} />
      ) : control.kind === "value" ? (
        <span {...stylex.props(s0.value, page && s0.pageValue)}>
          <Text size="tiny" tone="muted">
            {control.value}
          </Text>
        </span>
      ) : control.kind === "select" ? (
        <button
          {...stylex.props(s0.select, page && s0.pageSelect)}
          type="button"
          aria-haspopup="listbox"
          aria-label={`${title}: ${control.value}`}
          onClick={control.onPress}
        >
          <Text size={page ? "label" : "tiny"} tone={page ? "base" : "muted"}>
            {control.value}
          </Text>
          <Icon name="select" size={page ? 12 : 10} tone="subtle" />
        </button>
      ) : control.kind === "checkbox" ? (
        <input
          {...stylex.props(s0.checkbox)}
          type="checkbox"
          aria-label={title}
          checked={control.checked}
          disabled={control.disabled}
          onChange={(event) => control.onChange(event.currentTarget.checked)}
        />
      ) : (
        <button
          {...stylex.props(
            s0.switch,
            control.checked && s0.switchOn,
            page && s0.pageSwitch,
            page && control.checked && s0.pageSwitchOn,
          )}
          type="button"
          role="switch"
          aria-checked={control.checked}
          aria-label={title}
          disabled={control.disabled}
          onClick={() => control.onChange(!control.checked)}
        >
          <span
            {...stylex.props(
              s0.knob,
              control.checked && s0.knobOn,
              page && s0.pageKnob,
              page && control.checked && s0.pageKnobOn,
            )}
            aria-hidden="true"
          />
        </button>
      )}
    </div>
  )
  if (footer === undefined) return rowContent
  return (
    <div
      {...stylex.props(
        s0.rowWithFooter,
        page && s0.pageRowWithFooter,
        highlighted && s0.highlighted,
      )}
      ref={reveal}
      data-outer-settings-highlighted={highlighted ? "" : undefined}
    >
      {rowContent}
      {footer}
    </div>
  )
}
