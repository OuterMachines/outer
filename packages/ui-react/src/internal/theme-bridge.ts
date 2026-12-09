import {
  admitThemeRendererGenerationDataV3,
  messageForegroundColor,
  type ThemeRendererGenerationDataV3,
} from "@outer/design-contract"
import { Effect, Schema } from "effect"

import {
  makeThemePropertyEntries,
  type ThemePropertyEntry,
} from "#internal/theme-property-map"

export const accentThemeProperties = (color: string) => {
  const readable = `light-dark(color-mix(in srgb, ${color}, black 55%), color-mix(in srgb, ${color}, white 40%))`
  return {
    "--outer-accent-base": color,
    "--outer-accent-hover": `color-mix(in srgb, ${color}, var(--outer-foreground-base) 12%)`,
    "--outer-accent-active": `color-mix(in srgb, ${color}, var(--outer-foreground-base) 20%)`,
    "--outer-accent-on-solid": messageForegroundColor(color),
    "--outer-accent-on-surface": readable,
    "--outer-accent-surface": `color-mix(in srgb, ${color} 14%, transparent)`,
    "--outer-accent-border": `color-mix(in srgb, ${color} 35%, transparent)`,
    "--outer-focus-ring": readable,
    "--outer-focus-halo": `color-mix(in srgb, ${color} 22%, transparent)`,
    "--outer-selection-surface": `color-mix(in srgb, ${color} 24%, transparent)`,
    "--outer-selection-foreground": "var(--outer-foreground-base)",
    "--outer-selection-border": `color-mix(in srgb, ${color} 45%, transparent)`,
  }
}

export const scopedAccentThemeProperties = (color: string) => ({
  ...accentThemeProperties(color),
  "--color-accent": "var(--outer-accent-base)",
  "--color-accent-muted": "var(--outer-accent-surface)",
  "--color-on-accent": "var(--outer-accent-on-solid)",
  "--color-text-accent": "var(--outer-accent-on-surface)",
  "--color-icon-accent": "var(--outer-accent-on-surface)",
  "--focus-outline-color": "var(--outer-focus-ring)",
})

const PreparationAppearanceSchema = Schema.Literals(["light", "dark"])

export const OuterReactThemePreparationFailureSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("ThemeEnvelopeInvalid"),
    envelope: PreparationAppearanceSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("ThemeAppearanceMismatch"),
    envelope: PreparationAppearanceSchema,
    actual: PreparationAppearanceSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("ThemeCompilationContextMismatch"),
  }),
])
export type OuterReactThemePreparationFailure = Schema.Schema.Type<
  typeof OuterReactThemePreparationFailureSchema
>

declare const PreparedOuterReactThemeTypeId: unique symbol
class PreparedOuterReactThemeValue {
  declare readonly [PreparedOuterReactThemeTypeId]: void
}
export type PreparedOuterReactTheme = PreparedOuterReactThemeValue

export type OuterThemeAppearance = "light" | "dark" | "system"

interface PreparedThemeState {
  readonly properties: ReadonlyArray<ThemePropertyEntry>
  readonly attributes: ReadonlyArray<readonly [name: string, value: string]>
}
type ThemeEnvelopeInput = ThemeRendererGenerationDataV3 | Schema.JsonObject

const preparedThemes = new WeakMap<
  PreparedOuterReactTheme,
  PreparedThemeState
>()

const decodeEnvelope = (
  envelope: "light" | "dark",
  value: ThemeEnvelopeInput,
): Effect.Effect<
  ThemeRendererGenerationDataV3,
  OuterReactThemePreparationFailure
> =>
  admitThemeRendererGenerationDataV3(value).pipe(
    Effect.mapError(
      (): OuterReactThemePreparationFailure => ({
        version: 1,
        _tag: "ThemeEnvelopeInvalid",
        envelope,
      }),
    ),
  )

const appearanceFailure = (
  envelope: "light" | "dark",
  actual: "light" | "dark",
): OuterReactThemePreparationFailure => ({
  version: 1,
  _tag: "ThemeAppearanceMismatch",
  envelope,
  actual,
})

const contextFailure: OuterReactThemePreparationFailure = {
  version: 1,
  _tag: "ThemeCompilationContextMismatch",
}

export const prepareOuterReactTheme = (input: {
  readonly light: ThemeEnvelopeInput
  readonly dark: ThemeEnvelopeInput
}): Effect.Effect<PreparedOuterReactTheme, OuterReactThemePreparationFailure> =>
  Effect.gen(function* () {
    const light = yield* decodeEnvelope("light", input.light)
    const dark = yield* decodeEnvelope("dark", input.dark)
    if (light.source.appearance !== "light") {
      return yield* Effect.fail(
        appearanceFailure("light", light.source.appearance),
      )
    }
    if (dark.source.appearance !== "dark") {
      return yield* Effect.fail(
        appearanceFailure("dark", dark.source.appearance),
      )
    }
    if (
      light.compilationContext.reduceTransparency !==
      dark.compilationContext.reduceTransparency
    ) {
      return yield* Effect.fail(contextFailure)
    }

    const prepared = Object.freeze(new PreparedOuterReactThemeValue())
    const attributes = Object.freeze([
      Object.freeze(["data-outer-theme-contract-version", "1"] as const),
      Object.freeze([
        "data-outer-theme-light-fingerprint",
        light.fingerprint,
      ] as const),
      Object.freeze([
        "data-outer-theme-dark-fingerprint",
        dark.fingerprint,
      ] as const),
    ])
    preparedThemes.set(
      prepared,
      Object.freeze({
        properties: makeThemePropertyEntries(light, dark),
        attributes,
      }),
    )
    return prepared
  })

const requirePreparedTheme = (
  prepared: PreparedOuterReactTheme,
): PreparedThemeState => {
  const state = preparedThemes.get(prepared)
  if (state === undefined) {
    throw new TypeError(
      "OuterThemeProvider requires a value issued by prepareOuterReactTheme.",
    )
  }
  return state
}

function installPreparedThemeOnRoot(
  prepared: PreparedOuterReactTheme,
  appearance: OuterThemeAppearance,
  root: HTMLElement,
): () => void {
  const state = requirePreparedTheme(prepared)
  const previousProperties = state.properties.map(([name]) =>
    Object.freeze([
      name,
      root.style.getPropertyValue(name),
      root.style.getPropertyPriority(name),
    ] as const),
  )
  const appearanceAttribute = "data-outer-theme-appearance"
  const previousAttributes = [
    ...state.attributes,
    [appearanceAttribute, appearance] as const,
  ].map(([name]) =>
    Object.freeze([
      name,
      root.hasAttribute(name),
      root.getAttribute(name),
    ] as const),
  )

  for (const [name, value] of state.properties) {
    root.style.setProperty(name, value)
  }
  for (const [name, value] of state.attributes) {
    root.setAttribute(name, value)
  }
  root.setAttribute(appearanceAttribute, appearance)

  return () => {
    for (const [name, value, priority] of previousProperties) {
      if (value === "") root.style.removeProperty(name)
      else root.style.setProperty(name, value, priority)
    }
    for (const [name, existed, value] of previousAttributes) {
      if (!existed) root.removeAttribute(name)
      else root.setAttribute(name, value!)
    }
  }
}

interface RootThemeLease {
  readonly restore: () => void
  readonly previous: RootThemeLease | undefined
  active: boolean
}

const rootThemeLeases = new WeakMap<HTMLElement, RootThemeLease>()

export function applyPreparedThemeToRoot(
  prepared: PreparedOuterReactTheme,
  appearance: OuterThemeAppearance,
  root: HTMLElement,
): () => void {
  const lease: RootThemeLease = {
    restore: installPreparedThemeOnRoot(prepared, appearance, root),
    previous: rootThemeLeases.get(root),
    active: true,
  }
  rootThemeLeases.set(root, lease)
  return () => {
    if (!lease.active) return
    lease.active = false
    let current = rootThemeLeases.get(root)
    while (current !== undefined && !current.active) {
      current.restore()
      current = current.previous
    }
    if (current === undefined) rootThemeLeases.delete(root)
    else rootThemeLeases.set(root, current)
  }
}
