import { type ReactNode, useInsertionEffect } from "react"

import {
  applyPreparedPresentationPreferencesToRoot,
  prepareOuterReactPresentationPreferences,
  type PreparedOuterReactPresentationPreferences,
} from "#internal/presentation-preferences"

export { prepareOuterReactPresentationPreferences }
export type {
  OuterReactPresentationApplication,
  OuterReactPresentationEnvironment,
} from "#contracts/presentation-preferences"
export type { PreparedOuterReactPresentationPreferences }

export interface OuterPresentationPreferencesProviderProps {
  readonly preferences: PreparedOuterReactPresentationPreferences
  readonly children: ReactNode
}

export function OuterPresentationPreferencesProvider({
  preferences,
  children,
}: OuterPresentationPreferencesProviderProps) {
  useInsertionEffect(() => {
    if (typeof document === "undefined") return undefined
    return applyPreparedPresentationPreferencesToRoot(
      preferences,
      document.documentElement,
    )
  }, [preferences])

  return <>{children}</>
}
