import * as stylex from "@stylexjs/stylex"
import { Tooltip as AstryxTooltip } from "@astryxdesign/core/Tooltip"
import type { InputHTMLAttributes, ReactNode } from "react"
import { styles as s } from "#components/startup-screen/startup-screen.stylex"
import { styles as frame } from "#components/workspace-layout/workspace-layout.stylex"
import { styles as logo } from "#components/logo-loader/logo-loader.stylex"
import { OuterLogo } from "#icons/outer-logo/outer-logo"
import { WindowBackground } from "#components/window-background/window-background"

export function StartupScreen({
  children,
  form = false,
  label = "Outer setup",
  animate = true,
  spacious = false,
}: {
  readonly children: ReactNode
  readonly form?: boolean
  readonly label?: string
  readonly animate?: boolean
  readonly spacious?: boolean
}) {
  return (
    <WindowBackground label={label}>
      <div {...stylex.props(s.frame)}>
        <div
          {...stylex.props(frame.titlebarDragLayer)}
          data-outer-window-drag-layer="native-titlebar"
          aria-hidden="true"
        />
        <div
          {...stylex.props(
            s.viewport,
            form && s.formViewport,
            spacious && s.spaciousViewport,
          )}
          data-outer-startup-scroll="true"
        >
          <div
            {...stylex.props(
              s.centered,
              !form && logo.startupAnchor,
              form && s.panel,
              spacious && s.spacious,
              form && !animate && s.panelStill,
            )}
          >
            {!form && (
              <header {...stylex.props(s.brand)}>
                <OuterLogo size={96} />
              </header>
            )}
            <div {...stylex.props(s.body)}>{children}</div>
          </div>
        </div>
      </div>
    </WindowBackground>
  )
}

export function StartupStatus({
  children,
  tone = "neutral",
}: {
  readonly children: ReactNode
  readonly tone?: "neutral" | "critical"
}) {
  return (
    <p
      {...stylex.props(s.status, tone === "critical" && s.error)}
      role={tone === "critical" ? "alert" : "status"}
    >
      {children}
    </p>
  )
}

export function StartupProgress({
  stage = { current: 1, total: 5 },
  progress,
}: {
  readonly stage?: { readonly current: number; readonly total: number }
  readonly progress?: { readonly completed: number; readonly total: number }
}) {
  const completed = Math.max(0, Math.min(stage.current - 1, stage.total))
  return (
    <div {...stylex.props(s.progress)}>
      <div
        {...stylex.props(s.track)}
        role="progressbar"
        aria-label="Startup stages"
        aria-valuemin={0}
        aria-valuemax={stage.total}
        aria-valuenow={completed}
        aria-valuetext={`Stage ${stage.current} of ${stage.total}`}
      >
        <div {...stylex.props(s.fill(completed / stage.total))} />
      </div>
      <p {...stylex.props(s.count)}>
        Stage {stage.current} of {stage.total}
        {progress && (
          <>
            {" "}
            · {progress.completed} of {progress.total} plugins prepared
          </>
        )}
      </p>
    </div>
  )
}

export function StartupActions({
  children,
  centered = false,
}: {
  readonly children: ReactNode
  readonly centered?: boolean
}) {
  return (
    <div {...stylex.props(s.actions, centered && s.centeredActions)}>
      {children}
    </div>
  )
}

export function StartupField({
  label,
  error,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  readonly label: string
  readonly error?: string
}) {
  return (
    <label {...stylex.props(s.field)}>
      <span {...stylex.props(s.fieldLabel)}>{label}</span>
      <AstryxTooltip
        content={
          error ? (
            <span {...stylex.props(s.error)} role="alert">
              {error}
            </span>
          ) : null
        }
        isOpen={Boolean(error)}
        focusTrigger="never"
        placement="below"
        alignment="start"
      >
        <input
          {...input}
          {...stylex.props(s.input)}
          aria-invalid={error ? true : undefined}
        />
      </AstryxTooltip>
    </label>
  )
}

export function StartupForm({
  children,
  title,
  description,
  actions,
  onSubmit,
  onInput,
  onKeyDown,
}: {
  readonly children: ReactNode
  readonly title: string
  readonly description: string
  readonly actions: ReactNode
  readonly onSubmit: React.FormEventHandler<HTMLFormElement>
  readonly onInput?: React.FormEventHandler<HTMLFormElement>
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLFormElement>
}) {
  return (
    <form
      {...stylex.props(s.form)}
      onSubmit={onSubmit}
      onInput={onInput}
      onKeyDown={onKeyDown}
    >
      <StartupPanel title={title} description={description} actions={actions}>
        {children}
      </StartupPanel>
    </form>
  )
}

export function StartupPanel({
  title,
  description,
  children,
  actions,
  wide = false,
  compact = false,
}: {
  readonly title: string
  readonly description: ReactNode
  readonly children: ReactNode
  readonly actions: ReactNode
  readonly wide?: boolean
  readonly compact?: boolean
}) {
  return (
    <>
      <header {...stylex.props(s.formHeader, compact && s.compactHeader)}>
        <h1 {...stylex.props(s.formTitle)}>{title}</h1>
        <p
          {...stylex.props(s.formDescription, compact && s.compactDescription)}
        >
          {description}
        </p>
      </header>
      <div
        {...stylex.props(
          s.fields,
          wide && s.wideFields,
          compact && s.compactFields,
        )}
      >
        {children}
      </div>
      <footer {...stylex.props(s.formFooter, compact && s.compactFooter)}>
        {actions}
      </footer>
    </>
  )
}
