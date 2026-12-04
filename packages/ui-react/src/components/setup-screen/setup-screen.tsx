import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import { styles as s } from "#components/setup-screen/setup-screen.stylex"
import { styles as startup } from "#components/startup-screen/startup-screen.stylex"
import {
  StartupScreen,
  StartupPanel,
} from "#components/startup-screen/startup-screen"
import { Button } from "#components/button/button"

export function SetupProfile({
  children,
  colors,
}: {
  readonly children: ReactNode
  readonly colors: ReactNode
}) {
  return (
    <div {...stylex.props(s.profile)}>
      {children}
      <div {...stylex.props(s.profileColors)}>{colors}</div>
    </div>
  )
}

export interface SetupScreenAction {
  readonly label: string
  readonly onPress?: () => void
  readonly disabled?: boolean
}

export function SetupScreen({
  title,
  subtitle,
  children,
  secondaryAction,
  alternateAction,
  primaryAction,
  status,
  error,
  marketplace = false,
}: {
  readonly title: string
  readonly subtitle: ReactNode
  readonly children: ReactNode
  readonly secondaryAction?: SetupScreenAction
  readonly alternateAction?: SetupScreenAction
  readonly primaryAction: SetupScreenAction
  readonly status?: ReactNode
  readonly marketplace?: boolean
  readonly error?: string
}) {
  return (
    <StartupScreen
      form
      label="Set up Outer"
      animate={false}
      spacious={marketplace}
    >
      <div
        {...stylex.props(startup.form, marketplace && startup.spaciousForm)}
        data-outer-setup-scroll="true"
      >
        <StartupPanel
          title={title}
          description={subtitle}
          wide
          compact={marketplace}
          actions={
            <>
              {secondaryAction && (
                <Button
                  size="startup"
                  key="back"
                  disabled={secondaryAction.disabled}
                  onPress={secondaryAction.onPress}
                >
                  {secondaryAction.label}
                </Button>
              )}

              <Button
                size="startup"
                variant="solid"
                key="continue"
                disabled={primaryAction.disabled}
                onPress={primaryAction.onPress}
              >
                {primaryAction.label}
              </Button>
            </>
          }
        >
          <div {...stylex.props(s.body)}>{children}</div>
          {alternateAction && (
            <div {...stylex.props(s.alternate)}>
              <Button
                size="startup"
                disabled={alternateAction.disabled}
                onPress={alternateAction.onPress}
              >
                {alternateAction.label}
              </Button>
            </div>
          )}
          {error ? (
            <span {...stylex.props(s.status, s.error)} role="alert">
              {error}
            </span>
          ) : status ? (
            <span {...stylex.props(s.status)} role="status">
              {status}
            </span>
          ) : null}
        </StartupPanel>
      </div>
    </StartupScreen>
  )
}
