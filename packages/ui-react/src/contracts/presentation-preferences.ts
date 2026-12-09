import {
  PresentationPreferenceApplicationResultSchema,
  PresentationPreferencesSchema,
} from "@outer/design-contract"
import { Schema } from "effect"

export const OuterReactPresentationEnvironmentSchema = Schema.Struct({
  finePointer: Schema.Boolean,
  reducedMotionSystem: Schema.Literals([
    "reduced",
    "not-reduced",
    "unavailable",
  ]),
  reducedMotionHostEnforced: Schema.Boolean,
  reducedTransparencySystem: Schema.Literals([
    "reduced",
    "not-reduced",
    "unavailable",
  ]),
  reducedTransparencyHostEnforced: Schema.Boolean,
  fontSmoothing: Schema.Literals(["grayscale-controllable", "unavailable"]),
})
export type OuterReactPresentationEnvironment = Schema.Schema.Type<
  typeof OuterReactPresentationEnvironmentSchema
>

export const OuterReactPresentationApplicationSchema = Schema.Struct({
  pointerCursor: PresentationPreferenceApplicationResultSchema,
  uiFontSizePx: PresentationPreferenceApplicationResultSchema,
  codeFontSizePx: PresentationPreferenceApplicationResultSchema,
  reduceMotion: PresentationPreferenceApplicationResultSchema,
  reduceTransparency: PresentationPreferenceApplicationResultSchema,
  diffMarkers: PresentationPreferenceApplicationResultSchema,
  fontSmoothing: PresentationPreferenceApplicationResultSchema,
})
export type OuterReactPresentationApplication = Schema.Schema.Type<
  typeof OuterReactPresentationApplicationSchema
>

export const OuterReactPresentationPreparationInputSchema = Schema.Struct({
  preferences: PresentationPreferencesSchema,
  environment: OuterReactPresentationEnvironmentSchema,
})
