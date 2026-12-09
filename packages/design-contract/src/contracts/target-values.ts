import { Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const exactOklch = <
  const Lightness extends number,
  const Chroma extends number,
  const Hue extends number,
>(
  lightnessPermyriad: Lightness,
  chromaPermyriad: Chroma,
  hueTenths: Hue,
) =>
  Schema.Struct({
    space: Schema.Literal("oklch"),
    lightnessPermyriad: Schema.Literal(lightnessPermyriad),
    chromaPermyriad: Schema.Literal(chromaPermyriad),
    hueTenths: Schema.Literal(hueTenths),
  })

const exactRampEntry = <
  const Step extends number,
  const Lightness extends number,
  const Chroma extends number,
  const Hue extends number,
>(
  step: Step,
  lightnessPermyriad: Lightness,
  chromaPermyriad: Chroma,
  hueTenths: Hue,
) =>
  Schema.Struct({
    step: Schema.Literal(step),
    color: exactOklch(lightnessPermyriad, chromaPermyriad, hueTenths),
  })

export const OuterTargetValuesV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  primitive: Schema.Struct({
    color: Schema.Struct({
      accent: Schema.Struct({
        hueTenths: Schema.Literal(2_443),
      }),
      error: Schema.Tuple([
        exactRampEntry(50, 9_850, 84, 202),
        exactRampEntry(100, 9_640, 189, 202),
        exactRampEntry(200, 9_280, 386, 202),
        exactRampEntry(300, 8_780, 631, 202),
        exactRampEntry(400, 8_200, 898, 202),
        exactRampEntry(500, 7_600, 1_178, 202),
        exactRampEntry(600, 6_790, 1_122, 202),
        exactRampEntry(700, 5_850, 975, 202),
        exactRampEntry(800, 4_870, 806, 202),
        exactRampEntry(900, 3_920, 624, 202),
        exactRampEntry(950, 3_070, 463, 202),
      ]),
    }),
    typographyPx: Schema.Struct({
      meta: Schema.Literal(11.5),
      body: Schema.Literal(13),
      title: Schema.Literal(13.5),
      prose: Schema.Literal(15),
      display: Schema.Literal(16),
    }),
    radiusPx: Schema.Struct({
      steps: Schema.Tuple([
        Schema.Literal(2),
        Schema.Literal(4),
        Schema.Literal(6),
        Schema.Literal(8),
      ]),
      pill: Schema.Literal(999),
    }),
  }),
})
export type OuterTargetValuesV1 = Schema.Schema.Type<
  typeof OuterTargetValuesV1Schema
>

const decodeOuterTargetValuesV1 = Schema.decodeUnknownSync(
  OuterTargetValuesV1Schema,
  strictDecodeOptions,
)

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export const OUTER_TARGET_VALUES_V1: OuterTargetValuesV1 = deepFreeze(
  decodeOuterTargetValuesV1({
    version: 1,
    primitive: {
      color: {
        accent: { hueTenths: 2_443 },
        error: [
          {
            step: 50,
            color: {
              space: "oklch",
              lightnessPermyriad: 9_850,
              chromaPermyriad: 84,
              hueTenths: 202,
            },
          },
          {
            step: 100,
            color: {
              space: "oklch",
              lightnessPermyriad: 9_640,
              chromaPermyriad: 189,
              hueTenths: 202,
            },
          },
          {
            step: 200,
            color: {
              space: "oklch",
              lightnessPermyriad: 9_280,
              chromaPermyriad: 386,
              hueTenths: 202,
            },
          },
          {
            step: 300,
            color: {
              space: "oklch",
              lightnessPermyriad: 8_780,
              chromaPermyriad: 631,
              hueTenths: 202,
            },
          },
          {
            step: 400,
            color: {
              space: "oklch",
              lightnessPermyriad: 8_200,
              chromaPermyriad: 898,
              hueTenths: 202,
            },
          },
          {
            step: 500,
            color: {
              space: "oklch",
              lightnessPermyriad: 7_600,
              chromaPermyriad: 1_178,
              hueTenths: 202,
            },
          },
          {
            step: 600,
            color: {
              space: "oklch",
              lightnessPermyriad: 6_790,
              chromaPermyriad: 1_122,
              hueTenths: 202,
            },
          },
          {
            step: 700,
            color: {
              space: "oklch",
              lightnessPermyriad: 5_850,
              chromaPermyriad: 975,
              hueTenths: 202,
            },
          },
          {
            step: 800,
            color: {
              space: "oklch",
              lightnessPermyriad: 4_870,
              chromaPermyriad: 806,
              hueTenths: 202,
            },
          },
          {
            step: 900,
            color: {
              space: "oklch",
              lightnessPermyriad: 3_920,
              chromaPermyriad: 624,
              hueTenths: 202,
            },
          },
          {
            step: 950,
            color: {
              space: "oklch",
              lightnessPermyriad: 3_070,
              chromaPermyriad: 463,
              hueTenths: 202,
            },
          },
        ],
      },
      typographyPx: {
        meta: 11.5,
        body: 13,
        title: 13.5,
        prose: 15,
        display: 16,
      },
      radiusPx: { steps: [2, 4, 6, 8], pill: 999 },
    },
  }),
)
