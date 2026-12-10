// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { BundledFontProvider } from "@betteroffice/docx/layout"
import {
  configureFontCdn,
  loadBundledFontBytes,
  resolveBundledFamilyFace,
  resolveLastResortFace,
  resolveMetricCompatFace,
  resolveScriptFallbackFace,
  type BundledFontFace,
} from "@betteroffice/fonts"

// Load every face from local bundled assets so no external font CDN request leaves the machine.
configureFontCdn({ baseUrl: false })

export function wordFonts(): BundledFontProvider {
  const loader = (face: BundledFontFace | undefined) =>
    face ? () => loadFace(face) : undefined

  return {
    resolve: (family, bold, italic) =>
      loader(resolveMetricCompatFace(family, bold, italic)),
    resolveFamily: (family, bold, italic) =>
      loader(resolveBundledFamilyFace(family, bold, italic)),
    resolveScriptFallback: (script, bold, italic) =>
      loader(resolveScriptFallbackFace(script, bold, italic)),
    resolveLastResort: (family, bold, italic) => () =>
      loadFace(resolveLastResortFace(family, bold, italic, "word")),
  }
}

export function presentationFace(
  family: string,
  bold: boolean,
  italic: boolean,
): BundledFontFace {
  return (
    resolveMetricCompatFace(family, bold, italic) ??
    resolveBundledFamilyFace(family, bold, italic) ??
    resolveLastResortFace(family, bold, italic, "powerpoint")
  )
}

export function sheetFace(
  family: string,
  bold: boolean,
  italic: boolean,
): BundledFontFace | undefined {
  return (
    resolveMetricCompatFace(family, bold, italic) ??
    resolveBundledFamilyFace(family, bold, italic) ??
    resolveBundledFamilyFace(family, bold, false) ??
    resolveBundledFamilyFace(family, false, false)
  )
}

export function loadFace(face: BundledFontFace) {
  return loadBundledFontBytes(face)
}
