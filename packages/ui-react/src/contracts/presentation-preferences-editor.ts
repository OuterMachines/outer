import { PresentationPreferencesSchema } from "@outer/design-contract"
import { Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const PointerCursorChangedSchema = Schema.Struct({
  _tag: Schema.Literal("pointer-cursor-changed"),
  value: PresentationPreferencesSchema.fields.pointerCursor,
})

const UiFontSizeChangedSchema = Schema.Struct({
  _tag: Schema.Literal("ui-font-size-changed"),
  value: PresentationPreferencesSchema.fields.uiFontSizePx,
})

const CodeFontSizeChangedSchema = Schema.Struct({
  _tag: Schema.Literal("code-font-size-changed"),
  value: PresentationPreferencesSchema.fields.codeFontSizePx,
})

const ReduceMotionChangedSchema = Schema.Struct({
  _tag: Schema.Literal("reduce-motion-changed"),
  value: PresentationPreferencesSchema.fields.reduceMotion,
})

const DiffMarkersChangedSchema = Schema.Struct({
  _tag: Schema.Literal("diff-markers-changed"),
  value: PresentationPreferencesSchema.fields.diffMarkers,
})

const FontSmoothingChangedSchema = Schema.Struct({
  _tag: Schema.Literal("font-smoothing-changed"),
  value: PresentationPreferencesSchema.fields.fontSmoothing,
})

const ReduceTransparencyChangedSchema = Schema.Struct({
  _tag: Schema.Literal("reduce-transparency-changed"),
  value: PresentationPreferencesSchema.fields.reduceTransparency,
})

export const PresentationPreferencesEditorChangeSchema = Schema.Union([
  PointerCursorChangedSchema,
  UiFontSizeChangedSchema,
  CodeFontSizeChangedSchema,
  ReduceMotionChangedSchema,
  DiffMarkersChangedSchema,
  FontSmoothingChangedSchema,
  ReduceTransparencyChangedSchema,
])
export type PresentationPreferencesEditorChange = Schema.Schema.Type<
  typeof PresentationPreferencesEditorChangeSchema
>

export const decodePresentationPreferencesEditorChange =
  Schema.decodeUnknownSync(
    PresentationPreferencesEditorChangeSchema,
    strictDecodeOptions,
  )
