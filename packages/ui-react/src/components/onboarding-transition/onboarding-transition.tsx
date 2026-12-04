import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import { AppLoadingScreen } from "#components/app-loading-screen/app-loading-screen"
import { styles } from "#components/onboarding-transition/onboarding-transition.stylex"

export function OnboardingTransition({
  children,
  leaving = false,
}: {
  readonly children: ReactNode
  readonly leaving?: boolean
}) {
  return (
    <>
      <div
        {...stylex.props(styles.frame, leaving && styles.leaving)}
        inert={leaving || undefined}
      >
        {children}
      </div>
      {leaving ? <AppLoadingScreen label="Loading Space" /> : null}
    </>
  )
}
