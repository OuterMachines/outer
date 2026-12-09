import { Effect, Schema } from "effect"

import {
  CompiledThemeTokensV1Schema,
  type ThemeCompilationFailureV1,
  ThemeCompilationContextV1Schema,
  type ThemeRendererGenerationDataV3,
  ThemeRendererGenerationDataV3Schema,
} from "#contracts/theme-compiler"
import { ThemeProfileSchema } from "#contracts/theme-profile"
import { evaluateThemeAccessibility } from "#internal/theme-accessibility"
import { compileThemeRecipesV3 } from "#internal/theme-recipes-v3"
import {
  hashThemeFingerprintMaterial,
  type ThemeFingerprintMaterialV3,
} from "#internal/theme-fingerprint"

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeTokens = Schema.decodeUnknownSync(
  CompiledThemeTokensV1Schema,
  strictDecodeOptions,
)
const decodeGenerationData = Schema.decodeUnknownSync(
  ThemeRendererGenerationDataV3Schema,
  strictDecodeOptions,
)
const invalidInput: ThemeCompilationFailureV1 = {
  version: 1,
  _tag: "ThemeInputInvalid",
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export function compileThemeProfileV3(
  input: unknown,
  contextInput: unknown,
): Effect.Effect<ThemeRendererGenerationDataV3, ThemeCompilationFailureV1> {
  const decodedInputs = Effect.all({
    profile: Schema.decodeUnknownEffect(
      ThemeProfileSchema,
      strictDecodeOptions,
    )(input),
    compilationContext: Schema.decodeUnknownEffect(
      ThemeCompilationContextV1Schema,
      strictDecodeOptions,
    )(contextInput),
  }).pipe(Effect.mapError(() => invalidInput))
  return Effect.gen(function* () {
    const { compilationContext, profile } = yield* decodedInputs
    const recipe = compileThemeRecipesV3(profile, compilationContext)
    if (recipe._tag === "Failure") return yield* Effect.fail(recipe.failure)
    const output = yield* Effect.sync(() => decodeTokens(recipe.tokens))
    const violations = evaluateThemeAccessibility(
      output,
      profile.inputs.contrast,
    )
    if (violations.length > 0) {
      const [first, ...rest] = violations
      return yield* Effect.fail({
        version: 1,
        _tag: "ThemeAccessibilityRejected",
        violations: [first!, ...rest],
      } satisfies ThemeCompilationFailureV1)
    }
    const material = {
      version: 3,
      contractVersion: 1,
      compilerVersion: 3,
      vocabularyVersion: 1,
      source: {
        appearance: profile.appearance,
        inputs: profile.inputs,
      },
      compilationContext,
      output,
    } as const
    const fingerprint = yield* Effect.sync(() =>
      hashThemeFingerprintMaterial(material),
    )
    const generationData = yield* Effect.sync(() =>
      decodeGenerationData({ ...material, fingerprint }),
    )
    return deepFreeze(generationData)
  })
}

export function admitThemeRendererGenerationDataV3(
  input: unknown,
): Effect.Effect<ThemeRendererGenerationDataV3, ThemeCompilationFailureV1> {
  const decodedGenerationData = Schema.decodeUnknownEffect(
    ThemeRendererGenerationDataV3Schema,
    strictDecodeOptions,
  )(input).pipe(Effect.mapError(() => invalidInput))
  return Effect.gen(function* () {
    const generationData = yield* decodedGenerationData
    const material = {
      version: generationData.version,
      contractVersion: generationData.contractVersion,
      compilerVersion: generationData.compilerVersion,
      vocabularyVersion: generationData.vocabularyVersion,
      source: generationData.source,
      compilationContext: generationData.compilationContext,
      output: generationData.output,
    } satisfies ThemeFingerprintMaterialV3
    const expectedFingerprint = yield* Effect.sync(() =>
      hashThemeFingerprintMaterial(material),
    )
    if (generationData.fingerprint !== expectedFingerprint) {
      return yield* Effect.fail(invalidInput)
    }
    return deepFreeze(generationData)
  })
}
