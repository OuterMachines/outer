import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import { styles as nav } from "#components/section-sidebar/section-sidebar.stylex"
import { styles as toggle } from "#components/settings-row/settings-row.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import { Selector } from "@astryxdesign/core/Selector"
import * as stylex from "@stylexjs/stylex"
import {
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { type UiIconName } from "#icons/types"

interface FormDialogNavigation {
  readonly label: string
  readonly items: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly icon: UiIconName
  }>
  readonly selected: string
  readonly onSelect: (id: string) => void
}

export function FormDialog({
  title,
  description,
  busy,
  pending = false,
  ready,
  submitLabel,
  pendingLabel = "Creating",
  error,
  secondaryAction,
  cancelButton = true,
  onClose,
  onSubmit,
  navigation,
  children,
}: {
  readonly navigation?: FormDialogNavigation
  readonly title: string
  readonly description?: string
  readonly busy: boolean
  readonly pending?: boolean
  readonly ready: boolean
  readonly submitLabel: string
  readonly pendingLabel?: string
  readonly error?: string
  readonly secondaryAction?: ReactNode
  readonly cancelButton?: boolean
  readonly onClose: () => void
  readonly onSubmit: () => void
  readonly children: ReactNode
}) {
  const id = useId()
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const dismissingPopover = useRef(false)
  return (
    <Dialog
      ref={dialogRef}
      isOpen
      purpose={busy ? "required" : "info"}
      padding={0}
      width={navigation === undefined ? 560 : 860}
      maxHeight={
        navigation === undefined
          ? "min(720px, calc(100dvh - 48px))"
          : "min(600px, 90dvh)"
      }
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
      onKeyDownCapture={(event: ReactKeyboardEvent<HTMLDialogElement>) => {
        dismissingPopover.current =
          event.key === "Escape" &&
          dialogRef.current?.querySelector('[popover="auto"]:popover-open') !=
            null
      }}
      onKeyUpCapture={() => {
        dismissingPopover.current = false
      }}
      onOpenChange={(open: boolean) => {
        if (!open && !busy && !dismissingPopover.current) onClose()
      }}
    >
      <form
        {...stylex.props(s.form, navigation !== undefined && s.navigatedForm)}
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && ready) onSubmit()
        }}
      >
        {navigation === undefined ? null : (
          <nav {...stylex.props(s.navigation)} aria-label={navigation.label}>
            <span {...stylex.props(s.navigationLabel)}>{navigation.label}</span>
            {navigation.items.map((item) => (
              <button
                key={item.id}
                type="button"
                {...stylex.props(
                  nav.row,
                  s.navigationItem,
                  item.id === navigation.selected && nav.selectedRow,
                  item.id === navigation.selected && p0.glassThumb,
                )}
                aria-current={
                  item.id === navigation.selected ? "page" : undefined
                }
                onClick={() => navigation.onSelect(item.id)}
              >
                <span {...stylex.props(nav.leading)} aria-hidden="true">
                  <Icon name={item.icon} size={16} tone="inherit" />
                </span>
                <span {...stylex.props(nav.label)}>{item.label}</span>
              </button>
            ))}
          </nav>
        )}
        <div {...stylex.props(s.pane)}>
          <header {...stylex.props(s.header)}>
            <div {...stylex.props(s.heading)}>
              <h2 id={`${id}-title`} {...stylex.props(s.title)}>
                {title}
              </h2>
              {description ? (
                <p id={`${id}-description`} {...stylex.props(s.description)}>
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton
              icon="close"
              label={`Close ${title}`}
              round
              material
              disabled={busy}
              onPress={onClose}
            />
          </header>
          <div
            ref={bodyRef}
            {...stylex.props(s.body, scrollEdgeFade(bodyEdges))}
          >
            <fieldset {...stylex.props(s.fieldset)} disabled={busy}>
              {children}
            </fieldset>
          </div>
          <footer {...stylex.props(s.footer)}>
            {error ? (
              <p role="alert" {...stylex.props(s.error)}>
                {error}
              </p>
            ) : null}
            <div {...stylex.props(s.actions)}>
              {secondaryAction}
              {cancelButton ? (
                <Button size="card" onPress={onClose} disabled={busy}>
                  Cancel
                </Button>
              ) : null}
              <Button
                type="submit"
                variant="solid"
                size="card"
                loading={pending}
                disabled={busy || !ready}
              >
                {pending ? pendingLabel : submitLabel}
              </Button>
            </div>
          </footer>
        </div>
      </form>
    </Dialog>
  )
}

export function FormDialogField({
  label,
  optional = false,
  description,
  htmlFor,
  children,
}: {
  readonly label: string
  readonly optional?: boolean
  readonly description?: string
  readonly htmlFor?: string
  readonly children: ReactNode
}) {
  const content = (
    <>
      <span {...stylex.props(s.label)}>
        {label}
        {optional ? (
          <span {...stylex.props(s.optional)}> (optional)</span>
        ) : null}
      </span>
      {children}
      {description ? (
        <span {...stylex.props(s.hint)}>{description}</span>
      ) : null}
    </>
  )
  return htmlFor === undefined ? (
    <div {...stylex.props(s.field)}>{content}</div>
  ) : (
    <label {...stylex.props(s.field)} htmlFor={htmlFor}>
      {content}
    </label>
  )
}

export function FormDialogRow({
  label,
  description,
  children,
}: {
  readonly label: string
  readonly description?: string
  readonly children: ReactNode
}) {
  return (
    <div {...stylex.props(s.toggleRow)}>
      <span {...stylex.props(s.toggleCopy)}>
        <span {...stylex.props(s.label)}>{label}</span>
        {description ? (
          <span {...stylex.props(s.hint)}>{description}</span>
        ) : null}
      </span>
      <span {...stylex.props(s.rowControls)}>{children}</span>
    </div>
  )
}

export function FormDialogSwitch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string
  readonly description?: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <div {...stylex.props(s.toggleRow)}>
      <span {...stylex.props(s.toggleCopy)}>
        <span {...stylex.props(s.label)}>{label}</span>
        {description ? (
          <span {...stylex.props(s.hint)}>{description}</span>
        ) : null}
      </span>
      <button
        {...stylex.props(
          toggle.switch,
          toggle.pageSwitch,
          checked && toggle.pageSwitchOn,
        )}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span
          {...stylex.props(
            toggle.knob,
            toggle.pageKnob,
            checked && toggle.pageKnobOn,
          )}
          aria-hidden="true"
        />
      </button>
    </div>
  )
}

export function FormDialogSelect({
  label,
  value,
  choices,
  disabled,
  onValueChange,
}: {
  readonly label: string
  readonly value: string
  readonly choices: ReadonlyArray<{
    readonly value: string
    readonly label: string
  }>
  readonly disabled?: boolean
  readonly onValueChange: (value: string) => void
}) {
  return (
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
      searchPlaceholder={`Search ${label.toLowerCase()}`}
      width="100%"
      variant="input"
      size="md"
      xstyle={[s.input, p0.glassField]}
    />
  )
}
