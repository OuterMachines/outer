import { Schema, SchemaGetter } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const SafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) && !Object.is(value, -0)
      ? undefined
      : "Expected a safe integer other than negative zero.",
  ),
)

const UnicodeDisplayStringSchema = Schema.String.pipe(
  Schema.decode({
    decode: SchemaGetter.transform((value) => value.normalize("NFC")),
    encode: SchemaGetter.transform((value) => value.normalize("NFC")),
  }),
)

export const ThemeProfileNameSchema = UnicodeDisplayStringSchema.check(
  Schema.makeFilter((value) => {
    const scalarLength = Array.from(value).length
    if (scalarLength < 1 || scalarLength > 64) {
      return "Theme profile names must contain 1 to 64 Unicode scalar values."
    }
    if (/^\s|\s$/u.test(value)) {
      return "Theme profile names cannot have leading or trailing Unicode whitespace."
    }
    return /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
      ? "Theme profile names cannot contain control, format, surrogate, line, or paragraph separators."
      : undefined
  }),
).pipe(Schema.brand("ThemeProfileName"))
export type ThemeProfileName = Schema.Schema.Type<typeof ThemeProfileNameSchema>

export const OklchColorV1Schema = Schema.Struct({
  space: Schema.Literal("oklch"),
  lightnessPermyriad: SafeIntegerSchema.check(
    Schema.isBetween({ minimum: 0, maximum: 10_000 }),
  ),
  chromaPermyriad: SafeIntegerSchema.check(
    Schema.isBetween({ minimum: 0, maximum: 4_000 }),
  ),
  hueTenths: SafeIntegerSchema.check(
    Schema.isBetween({ minimum: 0, maximum: 3_599 }),
  ),
}).check(
  Schema.makeFilter((color) =>
    color.chromaPermyriad === 0 && color.hueTenths !== 0
      ? "Achromatic OKLCH colors must encode zero hue."
      : undefined,
  ),
)
export type OklchColorV1 = Schema.Schema.Type<typeof OklchColorV1Schema>

export const ThemeAppearanceSchema = Schema.Literals(["light", "dark"])
export type ThemeAppearance = Schema.Schema.Type<typeof ThemeAppearanceSchema>

export const ThemeSurfaceTreatmentSchema = Schema.Literals([
  "opaque",
  "translucent",
])
export type ThemeSurfaceTreatment = Schema.Schema.Type<
  typeof ThemeSurfaceTreatmentSchema
>

export const ThemeContrastSchema = Schema.Literals(["normal", "increased"])
export type ThemeContrast = Schema.Schema.Type<typeof ThemeContrastSchema>

export const ThemeUiFontFamilySchema = Schema.Literals([
  "outer.geist",
  "system.ui",
])
export type ThemeUiFontFamily = Schema.Schema.Type<
  typeof ThemeUiFontFamilySchema
>

export const ThemeCodeFontFamilySchema = Schema.Literals([
  "outer.geist-mono",
  "system.monospace",
])
export type ThemeCodeFontFamily = Schema.Schema.Type<
  typeof ThemeCodeFontFamilySchema
>

export const ThemeFontWeightSchema = Schema.Literals([400, 500, 600, 700])
export type ThemeFontWeight = Schema.Schema.Type<typeof ThemeFontWeightSchema>

const ThemeFontWeightPairSchema = Schema.Struct({
  regular: ThemeFontWeightSchema,
  strong: ThemeFontWeightSchema,
}).check(
  Schema.makeFilter((weights) =>
    weights.strong > weights.regular
      ? undefined
      : "Strong font weight must be greater than regular font weight.",
  ),
)

export const ThemeSemanticInputsV1Schema = Schema.Struct({
  accent: OklchColorV1Schema,
  background: Schema.Struct({
    canvas: OklchColorV1Schema,
    chrome: OklchColorV1Schema,
    raised: OklchColorV1Schema,
    hover: OklchColorV1Schema,
    sunken: OklchColorV1Schema,
  }),
  foreground: Schema.Struct({
    base: OklchColorV1Schema,
    muted: OklchColorV1Schema,
    subtle: OklchColorV1Schema,
  }),
  surfaceTreatment: ThemeSurfaceTreatmentSchema,
  contrast: ThemeContrastSchema,
  font: Schema.Struct({
    ui: Schema.Struct({
      family: ThemeUiFontFamilySchema,
      weights: ThemeFontWeightPairSchema,
    }),
    code: Schema.Struct({
      family: ThemeCodeFontFamilySchema,
      weights: ThemeFontWeightPairSchema,
    }),
  }),
})
export type ThemeSemanticInputsV1 = Schema.Schema.Type<
  typeof ThemeSemanticInputsV1Schema
>

function separatedByMinimum(left: number, right: number): boolean {
  return left === right || Math.abs(left - right) >= 150
}

function surfacePolarityIssue(
  profile: Schema.Schema.Type<typeof ThemeProfileBaseSchema>,
): string | undefined {
  const { appearance, inputs } = profile
  const { canvas, chrome, raised, hover, sunken } = inputs.background
  const l = (color: OklchColorV1) => color.lightnessPermyriad
  const canvasL = l(canvas)
  const adjacencyEdges: ReadonlyArray<readonly [number, number]> =
    appearance === "light"
      ? [
          [l(raised), canvasL],
          [l(raised), l(chrome)],
          [canvasL, l(hover)],
          [canvasL, l(sunken)],
        ]
      : [
          [l(raised), canvasL],
          [l(hover), canvasL],
          [canvasL, l(chrome)],
          [canvasL, l(sunken)],
        ]
  if (
    adjacencyEdges.some(([left, right]) => !separatedByMinimum(left, right))
  ) {
    return "Distinct adjacent surface stops must differ by at least 150 lightness permyriad."
  }
  if (appearance === "light") {
    return l(raised) >= canvasL &&
      l(chrome) < canvasL &&
      l(hover) < canvasL &&
      l(sunken) < canvasL
      ? undefined
      : "Light surfaces require raised at or above canvas, with chrome, hover, and sunken below canvas."
  }
  return l(raised) > canvasL &&
    l(hover) > canvasL &&
    l(chrome) <= canvasL &&
    l(sunken) <= canvasL
    ? undefined
    : "Dark surfaces require raised and hover above canvas, with chrome and sunken at or below canvas."
}

const ThemeProfileBaseSchema = Schema.Struct({
  version: Schema.Literal(1),
  name: ThemeProfileNameSchema,
  appearance: ThemeAppearanceSchema,
  inputs: ThemeSemanticInputsV1Schema,
})

export const ThemeProfileSchema = ThemeProfileBaseSchema.check(
  Schema.makeFilter(surfacePolarityIssue),
)
export type ThemeProfile = Schema.Schema.Type<typeof ThemeProfileSchema>

export const decodeThemeProfileName = Schema.decodeUnknownSync(
  ThemeProfileNameSchema,
  strictDecodeOptions,
)
export const decodeOklchColorV1 = Schema.decodeUnknownSync(
  OklchColorV1Schema,
  strictDecodeOptions,
)
export const decodeThemeSemanticInputsV1 = Schema.decodeUnknownSync(
  ThemeSemanticInputsV1Schema,
  strictDecodeOptions,
)
export const decodeThemeProfile = Schema.decodeUnknownSync(
  ThemeProfileSchema,
  strictDecodeOptions,
)
