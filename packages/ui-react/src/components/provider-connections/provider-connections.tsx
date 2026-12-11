import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { Effect } from "effect"
import {
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react"
import { Button } from "#components/button/button"
import { styles as fd } from "#components/form-dialog/form-dialog.stylex"
import { SecretInput } from "#components/secret-input/secret-input"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { Text } from "#components/text/text"
import { styles as s } from "#components/provider-connections/provider-connections.stylex"

export function ProviderConnectionModal({
  open,
  title,
  description,
  children,
  pending,
  onClose,
}: {
  readonly open: boolean
  readonly title: string
  readonly description: string
  readonly children: ReactNode
  readonly pending: boolean
  readonly onClose: () => void
}) {
  const id = useId()
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(open: boolean) => {
        if (!open && !pending) onClose()
      }}
      purpose={pending ? "required" : "info"}
      padding={0}
      width={480}
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.modal)}>
        <header {...stylex.props(fd.header, s.header)}>
          <div {...stylex.props(fd.heading)}>
            <h2 id={id} {...stylex.props(fd.title)}>
              {title}
            </h2>
            <p id={`${id}-description`} {...stylex.props(fd.description)}>
              {description}
            </p>
          </div>
          <IconButton
            icon="close"
            label="Close connection dialog"
            native
            size="compact"
            disabled={pending}
            onPress={onClose}
          />
        </header>
        <div ref={bodyRef} {...stylex.props(s.body, scrollEdgeFade(bodyEdges))}>
          {children}
        </div>
      </div>
    </Dialog>
  )
}

export function DeviceCodePanel({
  code,
  verificationUrl,
  openLabel,
  status,
  note,
}: {
  readonly code: string
  readonly verificationUrl: string | null
  readonly openLabel: string
  readonly status: string
  readonly note?: string | null
}) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    Effect.runFork(
      Effect.tryPromise(() => navigator.clipboard.writeText(code)).pipe(
        Effect.andThen(Effect.sync(() => setCopied(true))),
        Effect.ignore,
      ),
    )
  return (
    <div {...stylex.props(s.deviceCode)}>
      <Text size="caption" tone="muted">
        Enter this code when asked
      </Text>
      <div {...stylex.props(s.deviceCodeRow)}>
        <output aria-label="Sign-in code" {...stylex.props(s.deviceCodeValue)}>
          {code}
        </output>
        <span {...stylex.props(s.deviceCodeActions)}>
          <Button
            size="settings"
            variant="muted"
            label="Copy sign-in code"
            onPress={copy}
          >
            {copied ? "Copied" : "Copy code"}
          </Button>
        </span>
      </div>
      {verificationUrl &&
      URL.canParse(verificationUrl) &&
      (new URL(verificationUrl).protocol === "https:" ||
        new URL(verificationUrl).protocol === "http:") ? (
        <a
          href={verificationUrl}
          target="_blank"
          rel="noopener noreferrer"
          {...stylex.props(s.deviceCodeLink)}
        >
          {openLabel} <Icon name="external" size={12} tone="inherit" />
        </a>
      ) : null}
      <div role="status" {...stylex.props(s.deviceCodeStatus)}>
        <span aria-hidden="true" {...stylex.props(s.deviceCodePulse)} />
        <Text size="caption" tone="muted">
          {status}
        </Text>
      </div>
      {note ? (
        <Text size="caption" tone="subtle">
          {note}
        </Text>
      ) : null}
    </div>
  )
}

export function ProviderConnectionField({
  label,
  description,
  secret = false,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style"> & {
  readonly label: string
  readonly description?: string
  readonly secret?: boolean
}) {
  const id = useId()
  return (
    <label {...stylex.props(fd.field)} htmlFor={id}>
      <span {...stylex.props(fd.label)}>{label}</span>
      {secret ? (
        <SecretInput {...input} id={id} label={label} xstyle={fd.input} />
      ) : (
        <input {...input} id={id} {...stylex.props(fd.input)} />
      )}
      {description === undefined ? null : (
        <span {...stylex.props(fd.hint)}>{description}</span>
      )}
    </label>
  )
}

export function ProviderConnectionActions({
  start,
  children,
}: {
  readonly start?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <div {...stylex.props(s.actionsRow)}>
      {start === undefined ? <span /> : start}
      <div {...stylex.props(fd.actions)}>{children}</div>
    </div>
  )
}
