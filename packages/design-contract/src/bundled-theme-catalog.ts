import {
  type BundledThemeCatalogV1,
  decodeBundledThemeCatalogV1,
} from "#contracts/theme-library"

const achromatic = (lightnessPermyriad: number) => ({
  space: "oklch" as const,
  lightnessPermyriad,
  chromaPermyriad: 0,
  hueTenths: 0,
})

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export const BUNDLED_THEME_CATALOG_V2: BundledThemeCatalogV1 = deepFreeze(
  decodeBundledThemeCatalogV1({
    version: 1,
    profiles: [
      {
        id: "outer.default.light",
        profile: {
          version: 1,
          name: "Outer Light",
          appearance: "light",
          inputs: {
            accent: {
              space: "oklch",
              lightnessPermyriad: 6_520,
              chromaPermyriad: 1_000,
              hueTenths: 2_347,
            },
            background: {
              canvas: achromatic(10_000),
              chrome: achromatic(9_850),
              raised: achromatic(10_000),
              hover: achromatic(9_850),
              sunken: achromatic(9_850),
            },
            foreground: {
              base: achromatic(0),
              muted: achromatic(2_500),
              subtle: achromatic(3_800),
            },
            surfaceTreatment: "translucent",
            contrast: "normal",
            font: {
              ui: {
                family: "outer.geist",
                weights: { regular: 400, strong: 600 },
              },
              code: {
                family: "outer.geist-mono",
                weights: { regular: 400, strong: 600 },
              },
            },
          },
        },
      },
      {
        id: "outer.default.dark",
        profile: {
          version: 1,
          name: "Outer Dark",
          appearance: "dark",
          inputs: {
            accent: {
              space: "oklch",
              lightnessPermyriad: 7_983,
              chromaPermyriad: 1_014,
              hueTenths: 2_347,
            },
            background: {
              canvas: achromatic(1_200),
              chrome: achromatic(900),
              raised: achromatic(1_600),
              hover: achromatic(1_450),
              sunken: achromatic(900),
            },
            foreground: {
              base: achromatic(9_400),
              muted: achromatic(8_500),
              subtle: achromatic(7_200),
            },
            surfaceTreatment: "translucent",
            contrast: "normal",
            font: {
              ui: {
                family: "outer.geist",
                weights: { regular: 400, strong: 600 },
              },
              code: {
                family: "outer.geist-mono",
                weights: { regular: 400, strong: 600 },
              },
            },
          },
        },
      },
    ],
    pairs: [
      {
        id: "outer.default",
        lightProfileId: "outer.default.light",
        darkProfileId: "outer.default.dark",
      },
    ],
    defaultPairId: "outer.default",
  }),
)
