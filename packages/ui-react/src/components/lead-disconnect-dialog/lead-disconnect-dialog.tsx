import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { styles as s } from "#components/lead-disconnect-dialog/lead-disconnect-dialog.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useId, useState } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { RunningIcon } from "#icons/running/running"

export type LeadTakeOverMode = "temporary" | "permanent"

function AutoTakeOverStatus({
  targetMs,
  computerLabel,
}: {
  readonly targetMs: number
  readonly computerLabel: string
}) {
  const [now, setNow] = useState(Date.now)
  const follow = useCallback((element: HTMLSpanElement | null) => {
    if (element === null) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  const seconds = Math.max(0, Math.ceil((targetMs - now) / 1000))
  return (
    <span ref={follow}>
      {seconds > 1
        ? `If it stays offline, ${computerLabel} will take over automatically in ${seconds} seconds.`
        : `Taking over automatically on ${computerLabel}…`}
    </span>
  )
}

export function LeadDisconnectDialog({
  open,
  leadName,
  thisComputerName,
  autoTakeOverAt,
  statusDetail,
  canTakeOver,
  busy,
  error,
  onTakeOver,
  onDismiss,
}: {
  readonly open: boolean
  readonly leadName?: string
  readonly thisComputerName?: string
  readonly autoTakeOverAt?: string
  readonly statusDetail?: string
  readonly canTakeOver: boolean
  readonly busy: boolean
  readonly error?: string
  readonly onTakeOver: (mode: LeadTakeOverMode) => void
  readonly onDismiss: () => void
}) {
  const id = useId()
  const [mode, setMode] = useState<LeadTakeOverMode>("temporary")
  if (!open) return null
  const computerLabel = thisComputerName ?? "this computer"
  const leadLabel = leadName ?? "your lead computer"
  const description =
    leadName === undefined
      ? "Lost connection to your lead computer. Outer is trying to reconnect automatically."
      : `Lost connection to ${leadName}. Outer is trying to reconnect automatically.`
  const parsedTarget =
    autoTakeOverAt === undefined ? undefined : Date.parse(autoTakeOverAt)
  const targetMs =
    parsedTarget !== undefined && Number.isFinite(parsedTarget)
      ? parsedTarget
      : undefined
  return (
    <Dialog
      isOpen={open}
      purpose={busy ? "required" : "info"}
      padding={0}
      width={480}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
      onOpenChange={(next: boolean) => {
        if (!next && !busy) onDismiss()
      }}
    >
      <div
        {...stylex.props(s.shell)}
        data-testid="outer-lead-disconnect-dialog"
      >
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <div {...stylex.props(s.titleRow)}>
              <span {...stylex.props(s.spinner)} aria-hidden="true">
                <RunningIcon size={16} tone="muted" />
              </span>
              <h2 id={`${id}-title`} {...stylex.props(s.title)}>
                Reconnecting to lead
              </h2>
            </div>
            <p id={`${id}-description`} {...stylex.props(s.description)}>
              {description}
            </p>
          </div>
          <IconButton
            icon="close"
            label="Keep waiting in background"
            disabled={busy}
            onPress={onDismiss}
          />
        </header>

        <div {...stylex.props(s.body)}>
          {targetMs !== undefined || statusDetail !== undefined ? (
            <div {...stylex.props(s.statusCard)}>
              <span {...stylex.props(s.statusIcon)} aria-hidden="true">
                <Icon name="computers" size={14} tone="muted" />
              </span>
              {targetMs !== undefined ? (
                <AutoTakeOverStatus
                  key={targetMs}
                  targetMs={targetMs}
                  computerLabel={computerLabel}
                />
              ) : (
                <span>{statusDetail}</span>
              )}
            </div>
          ) : null}

          {canTakeOver ? (
            <div {...stylex.props(s.section)}>
              <span id={`${id}-mode-label`} {...stylex.props(s.sectionLabel)}>
                Or take over as lead on {computerLabel}
              </span>
              <div
                {...stylex.props(s.options)}
                role="radiogroup"
                aria-labelledby={`${id}-mode-label`}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "temporary"}
                  disabled={busy}
                  data-testid="lead-take-over-temporary"
                  onClick={() => setMode("temporary")}
                  {...stylex.props(
                    s.option,
                    mode === "temporary" && s.optionSelected,
                  )}
                >
                  <span
                    aria-hidden="true"
                    {...stylex.props(
                      s.radio,
                      mode === "temporary" && s.radioSelected,
                    )}
                  >
                    {mode === "temporary" ? (
                      <span {...stylex.props(s.radioDot)} />
                    ) : null}
                  </span>
                  <span {...stylex.props(s.optionCopy)}>
                    <span {...stylex.props(s.optionTitle)}>
                      Take over temporarily
                    </span>
                    <span {...stylex.props(s.optionDetail)}>
                      Lead on {computerLabel} now, and hand lead back
                      automatically once {leadLabel} reconnects.
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "permanent"}
                  disabled={busy}
                  data-testid="lead-take-over-permanent"
                  onClick={() => setMode("permanent")}
                  {...stylex.props(
                    s.option,
                    mode === "permanent" && s.optionSelected,
                  )}
                >
                  <span
                    aria-hidden="true"
                    {...stylex.props(
                      s.radio,
                      mode === "permanent" && s.radioSelected,
                    )}
                  >
                    {mode === "permanent" ? (
                      <span {...stylex.props(s.radioDot)} />
                    ) : null}
                  </span>
                  <span {...stylex.props(s.optionCopy)}>
                    <span {...stylex.props(s.optionTitle)}>
                      Take over permanently
                    </span>
                    <span {...stylex.props(s.optionDetail)}>
                      Make {computerLabel} your preferred lead so it stays lead
                      even after {leadLabel} returns.
                    </span>
                  </span>
                </button>
              </div>
            </div>
          ) : null}

          {error === undefined ? null : (
            <p role="alert" {...stylex.props(s.error)}>
              {error}
            </p>
          )}
        </div>

        <footer {...stylex.props(s.footer)}>
          <div {...stylex.props(s.footerActions)}>
            <Button
              size="card"
              variant="ghost"
              disabled={busy}
              onPress={onDismiss}
            >
              Keep waiting
            </Button>
            {canTakeOver ? (
              <Button
                size="card"
                variant="solid"
                loading={busy}
                onPress={() => onTakeOver(mode)}
              >
                {mode === "permanent"
                  ? "Take over permanently"
                  : "Take over as lead"}
              </Button>
            ) : null}
          </div>
        </footer>
      </div>
    </Dialog>
  )
}
