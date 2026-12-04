import {
  type PresentationPreferenceApplicationResult,
  type PresentationPreferences,
} from "@outer/design-contract"
import { Effect, Schema } from "effect"

import {
  OuterReactPresentationApplicationSchema,
  OuterReactPresentationPreparationInputSchema,
  type OuterReactPresentationApplication,
  type OuterReactPresentationEnvironment,
} from "#contracts/presentation-preferences"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const applied = Object.freeze({ status: "applied" } as const)
const contentAbsent = Object.freeze({
  status: "not-applicable",
  reason: "content-absent",
} as const)

type AttributeEntry = readonly [name: string, value: string | null]
type PropertyEntry = readonly [name: string, value: string]

interface PreparedPresentationState {
  readonly attributes: ReadonlyArray<AttributeEntry>
  readonly properties: ReadonlyArray<PropertyEntry>
}

declare const PreparedOuterReactPresentationPreferencesTypeId: unique symbol
class PreparedOuterReactPresentationPreferencesValue {
  declare readonly [PreparedOuterReactPresentationPreferencesTypeId]: void

  constructor(readonly application: OuterReactPresentationApplication) {}
}
export type PreparedOuterReactPresentationPreferences =
  PreparedOuterReactPresentationPreferencesValue

const preparedPresentations = new WeakMap<
  PreparedOuterReactPresentationPreferences,
  PreparedPresentationState
>()

const formatPixels = (value: number): string => `${value}px`

const resolvePointerCursor = (
  preferences: PresentationPreferences,
  environment: OuterReactPresentationEnvironment,
): readonly [PresentationPreferenceApplicationResult, string | null] =>
  environment.finePointer
    ? [applied, preferences.pointerCursor]
    : [
        {
          status: "not-applicable",
          reason: "no-fine-pointer",
        },
        null,
      ]

const resolveReduceMotion = (
  preferences: PresentationPreferences,
  environment: OuterReactPresentationEnvironment,
): readonly [PresentationPreferenceApplicationResult, boolean] => {
  if (preferences.reduceMotion === "on") return [applied, true]
  if (preferences.reduceMotion === "off") {
    return environment.reducedMotionHostEnforced
      ? [{ status: "degraded", reason: "host-enforced" }, true]
      : [applied, false]
  }
  if (environment.reducedMotionSystem === "unavailable") {
    return [{ status: "degraded", reason: "system-signal-unavailable" }, true]
  }
  if (environment.reducedMotionSystem === "reduced") {
    return [applied, true]
  }
  return environment.reducedMotionHostEnforced
    ? [{ status: "degraded", reason: "host-enforced" }, true]
    : [applied, false]
}

const resolveReduceTransparency = (
  preferences: PresentationPreferences,
  environment: OuterReactPresentationEnvironment,
): readonly [PresentationPreferenceApplicationResult, boolean] => {
  if (preferences.reduceTransparency === "on") return [applied, true]
  if (preferences.reduceTransparency === "off") {
    return environment.reducedTransparencyHostEnforced
      ? [{ status: "degraded", reason: "host-enforced" }, true]
      : [applied, false]
  }
  if (environment.reducedTransparencySystem === "unavailable") {
    return [{ status: "degraded", reason: "system-signal-unavailable" }, true]
  }
  if (environment.reducedTransparencySystem === "reduced") {
    return [applied, true]
  }
  return environment.reducedTransparencyHostEnforced
    ? [{ status: "degraded", reason: "host-enforced" }, true]
    : [applied, false]
}

const resolveFontSmoothing = (
  preferences: PresentationPreferences,
  environment: OuterReactPresentationEnvironment,
): readonly [PresentationPreferenceApplicationResult, string | null] =>
  environment.fontSmoothing === "grayscale-controllable"
    ? [applied, preferences.fontSmoothing]
    : [
        {
          status: "not-applicable",
          reason: "font-smoothing-unavailable",
        },
        null,
      ]

const freezeApplication = (
  value: OuterReactPresentationApplication,
): OuterReactPresentationApplication => {
  for (const result of Object.values(value)) Object.freeze(result)
  return Object.freeze(value)
}

export const prepareOuterReactPresentationPreferences = (input: unknown) =>
  Schema.decodeUnknownEffect(
    OuterReactPresentationPreparationInputSchema,
    strictDecodeOptions,
  )(input).pipe(
    Effect.map(({ preferences, environment }) => {
      const [pointerCursor, pointerCursorAttribute] = resolvePointerCursor(
        preferences,
        environment,
      )
      const [reduceMotion, reduceMotionEnabled] = resolveReduceMotion(
        preferences,
        environment,
      )
      const [reduceTransparency, reduceTransparencyEnabled] =
        resolveReduceTransparency(preferences, environment)
      const [fontSmoothing, fontSmoothingAttribute] = resolveFontSmoothing(
        preferences,
        environment,
      )
      const application = freezeApplication(
        Schema.decodeUnknownSync(
          OuterReactPresentationApplicationSchema,
          strictDecodeOptions,
        )({
          pointerCursor,
          uiFontSizePx: applied,
          codeFontSizePx: applied,
          reduceMotion,
          reduceTransparency,
          diffMarkers: contentAbsent,
          fontSmoothing,
        }),
      )
      const prepared = Object.freeze(
        new PreparedOuterReactPresentationPreferencesValue(application),
      )
      preparedPresentations.set(
        prepared,
        Object.freeze({
          attributes: Object.freeze([
            Object.freeze([
              "data-outer-pointer-cursor",
              pointerCursorAttribute,
            ] as const),
            Object.freeze([
              "data-outer-reduce-motion",
              String(reduceMotionEnabled),
            ] as const),
            Object.freeze([
              "data-outer-reduce-transparency",
              String(reduceTransparencyEnabled),
            ] as const),
            Object.freeze([
              "data-outer-font-smoothing",
              fontSmoothingAttribute,
            ] as const),
          ]),
          properties: Object.freeze([
            Object.freeze([
              "--outer-ui-font-meta-size",
              formatPixels(preferences.uiFontSizePx - 1.5),
            ] as const),
            Object.freeze([
              "--outer-ui-font-body-size",
              formatPixels(preferences.uiFontSizePx),
            ] as const),
            Object.freeze([
              "--outer-ui-font-title-size",
              formatPixels(preferences.uiFontSizePx + 0.5),
            ] as const),
            Object.freeze([
              "--outer-ui-font-prose-size",
              formatPixels(preferences.uiFontSizePx + 2),
            ] as const),
            Object.freeze([
              "--outer-ui-font-display-size",
              formatPixels(preferences.uiFontSizePx + 3),
            ] as const),
            Object.freeze([
              "--outer-code-font-size",
              formatPixels(preferences.codeFontSizePx),
            ] as const),
          ]),
        }),
      )
      return prepared
    }),
  )

const requirePreparedPresentation = (
  prepared: PreparedOuterReactPresentationPreferences,
): PreparedPresentationState => {
  const state = preparedPresentations.get(prepared)
  if (state === undefined) {
    throw new TypeError(
      "OuterPresentationPreferencesProvider requires a value issued by prepareOuterReactPresentationPreferences.",
    )
  }
  return state
}

const hasProperty = (style: CSSStyleDeclaration, name: string): boolean => {
  for (let index = 0; index < style.length; index += 1) {
    if (style.item(index) === name) return true
  }
  return false
}

export function applyPreparedPresentationPreferencesToRoot(
  prepared: PreparedOuterReactPresentationPreferences,
  root: HTMLElement,
): () => void {
  const state = requirePreparedPresentation(prepared)
  const previousProperties = state.properties.map(([name]) =>
    Object.freeze([
      name,
      hasProperty(root.style, name),
      root.style.getPropertyValue(name),
      root.style.getPropertyPriority(name),
    ] as const),
  )
  const previousAttributes = state.attributes.map(([name]) =>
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
    if (value === null) root.removeAttribute(name)
    else root.setAttribute(name, value)
  }

  return () => {
    for (const [name, existed, value, priority] of previousProperties) {
      if (!existed) root.style.removeProperty(name)
      else root.style.setProperty(name, value, priority)
    }
    for (const [name, existed, value] of previousAttributes) {
      if (!existed) root.removeAttribute(name)
      else root.setAttribute(name, value!)
    }
  }
}
