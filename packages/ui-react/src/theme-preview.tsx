import { ThemeContext } from "@astryxdesign/core/theme"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useCallback } from "react"

import { astryxThemeTheme } from "#generated/astryx-theme"
import { applyPreparedThemeToRoot } from "#internal/theme-bridge"
import { useOuterThemeProviderBoundary } from "#internal/theme-provider-boundary"
import {
  type OuterThemeProviderProps,
  type PreparedOuterReactTheme,
} from "#theme-bridge"
import { themePreviewStyles as styles } from "#theme-preview.stylex"

export interface OuterThemePreviewProps {
  readonly theme: PreparedOuterReactTheme
  readonly appearance: OuterThemeProviderProps["appearance"]
  readonly "aria-label": string
  readonly children: ReactNode
}

export interface OuterIsolatedThemePreviewProps {
  readonly theme: PreparedOuterReactTheme
  readonly appearance: "light" | "dark" | "system"
  readonly "aria-label": string
  readonly children: ReactNode
}

interface ThemePreviewSectionProps {
  readonly theme: PreparedOuterReactTheme
  readonly appearance: "light" | "dark" | "system"
  readonly ariaLabel: string
  readonly children: ReactNode
}

function ThemePreviewSection({
  theme,
  appearance,
  ariaLabel,
  children,
}: ThemePreviewSectionProps): ReactNode {
  const bindPreviewRoot = useCallback(
    (root: HTMLElement | null) => {
      if (root === null) return undefined
      const previousColorScheme = root.style.getPropertyValue("color-scheme")
      const previousColorSchemePriority =
        root.style.getPropertyPriority("color-scheme")
      const restorePreparedTheme = applyPreparedThemeToRoot(
        theme,
        appearance,
        root,
      )
      root.style.setProperty(
        "color-scheme",
        appearance === "system" ? "light dark" : appearance,
      )
      return () => {
        if (previousColorScheme === "") {
          root.style.removeProperty("color-scheme")
        } else {
          root.style.setProperty(
            "color-scheme",
            previousColorScheme,
            previousColorSchemePriority,
          )
        }
        restorePreparedTheme()
      }
    },
    [theme, appearance],
  )

  return (
    <ThemeContext value={{ theme: astryxThemeTheme, mode: appearance }}>
      <section
        {...stylex.props(styles.root)}
        ref={bindPreviewRoot}
        aria-label={ariaLabel}
        data-outer-theme-preview=""
        data-astryx-theme={astryxThemeTheme.name}
        data-theme={appearance === "system" ? undefined : appearance}
      >
        {children}
      </section>
    </ThemeContext>
  )
}

export function OuterThemePreview({
  theme,
  appearance,
  "aria-label": ariaLabel,
  children,
}: OuterThemePreviewProps): ReactNode {
  const isWithinOuterThemeProvider = useOuterThemeProviderBoundary()

  if (!isWithinOuterThemeProvider) {
    throw new TypeError(
      "OuterThemePreview must be rendered within OuterThemeProvider.",
    )
  }

  return (
    <ThemePreviewSection
      theme={theme}
      appearance={appearance}
      ariaLabel={ariaLabel}
    >
      {children}
    </ThemePreviewSection>
  )
}

export function OuterIsolatedThemePreview({
  theme,
  appearance,
  "aria-label": ariaLabel,
  children,
}: OuterIsolatedThemePreviewProps): ReactNode {
  return (
    <ThemePreviewSection
      theme={theme}
      appearance={appearance}
      ariaLabel={ariaLabel}
    >
      {children}
    </ThemePreviewSection>
  )
}
