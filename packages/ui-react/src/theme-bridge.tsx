import { Theme, ThemeContext } from "@astryxdesign/core/theme"
import {
  BUNDLED_THEME_CATALOG_V2,
  compileThemeProfileV3,
} from "@outer/design-contract"
import { Effect, Option } from "effect"
import { type ReactNode, useInsertionEffect, useLayoutEffect } from "react"

import { astryxThemeTheme } from "#generated/astryx-theme"
import {
  accentThemeProperties,
  applyPreparedThemeToRoot,
  type OuterThemeAppearance,
  type PreparedOuterReactTheme,
} from "#internal/theme-bridge"
import { OuterThemeProviderBoundaryContext } from "#internal/theme-provider-boundary"

import {
  type PreparedOuterReactTheme as PreparedDefaultTheme,
  prepareOuterReactTheme,
} from "#internal/theme-bridge"

export {
  OuterReactThemePreparationFailureSchema,
  prepareOuterReactTheme,
} from "#internal/theme-bridge"

/**
 * The bundled light and dark profiles, compiled with translucent surfaces
 * and prepared for the renderer. Static shells that have no appearance
 * document of their own use it so that chrome such as tooltips and popovers
 * still renders inside an Astryx theme root; the client application replaces
 * it with the account's own appearance once that is authenticated.
 */
export const prepareOuterReactDefaultTheme: Effect.Effect<PreparedDefaultTheme> =
  Effect.gen(function* () {
    const compile = (
      profile: (typeof BUNDLED_THEME_CATALOG_V2.profiles)[number],
    ) =>
      compileThemeProfileV3(
        {
          ...profile.profile,
          inputs: {
            ...profile.profile.inputs,
            surfaceTreatment: "translucent",
          },
        },
        { version: 1, reduceTransparency: false },
      )
    const [light, dark] = BUNDLED_THEME_CATALOG_V2.profiles
    if (light === undefined || dark === undefined) {
      return yield* Effect.die(
        new Error(
          "The bundled theme catalog must carry a light and a dark profile.",
        ),
      )
    }
    // The bundled profiles ship with this package; failing to prepare them is
    // a packaging defect rather than a recoverable error.
    return yield* prepareOuterReactTheme({
      light: yield* compile(light),
      dark: yield* compile(dark),
    })
  }).pipe(Effect.orDie)
export type {
  OuterReactThemePreparationFailure,
  PreparedOuterReactTheme,
} from "#internal/theme-bridge"

export interface OuterThemeProviderProps {
  readonly theme: PreparedOuterReactTheme
  readonly appearance: OuterThemeAppearance
  readonly children: ReactNode
}

export type OuterThemePresentationProviderProps = OuterThemeProviderProps

export function OuterThemePresentationProvider({
  appearance,
  children,
}: OuterThemePresentationProviderProps) {
  return (
    <OuterThemeProviderBoundaryContext value={true}>
      <ThemeContext value={{ theme: astryxThemeTheme, mode: appearance }}>
        {children}
      </ThemeContext>
    </OuterThemeProviderBoundaryContext>
  )
}

const identityAccentStorageKey = "outer.identity-accent"

export function OuterThemeProvider(props: OuterThemeProviderProps) {
  useInsertionEffect(() => {
    if (typeof document === "undefined") return undefined
    const cachedAccent = Effect.runSync(
      Effect.try(() =>
        window.localStorage.getItem(identityAccentStorageKey),
      ).pipe(Effect.option),
    )
    if (
      Option.isSome(cachedAccent) &&
      cachedAccent.value !== null &&
      CSS.supports("color", cachedAccent.value)
    )
      document.documentElement.style.setProperty(
        "--outer-identity-accent",
        cachedAccent.value,
      )
    return applyPreparedThemeToRoot(
      props.theme,
      props.appearance,
      document.documentElement,
    )
  }, [props.theme, props.appearance])

  return (
    <OuterThemePresentationProvider {...props}>
      <Theme theme={astryxThemeTheme} mode={props.appearance}>
        {props.children}
      </Theme>
    </OuterThemePresentationProvider>
  )
}

export function OnboardingAccentTheme({
  color,
  theme,
  children,
}: {
  readonly color: string
  readonly theme?: PreparedOuterReactTheme
  readonly children: ReactNode
}) {
  useLayoutEffect(
    () =>
      Effect.runSync(
        Effect.sync(() => {
          Effect.runSync(
            Effect.try(() =>
              window.localStorage.setItem(identityAccentStorageKey, color),
            ).pipe(Effect.option),
          )
          const root = document.documentElement
          root.style.setProperty("--outer-identity-accent", color)
          const properties = accentThemeProperties(color)
          const previous = Object.keys(properties).map((name) => ({
            name,
            value: root.style.getPropertyValue(name),
            priority: root.style.getPropertyPriority(name),
          }))
          for (const [name, value] of Object.entries(properties))
            root.style.setProperty(name, value)
          return () =>
            Effect.runSync(
              Effect.sync(() => {
                for (const { name, value, priority } of previous) {
                  if (value) root.style.setProperty(name, value, priority)
                  else root.style.removeProperty(name)
                }
              }),
            )
        }),
      ),
    [color, theme],
  )
  return children
}
