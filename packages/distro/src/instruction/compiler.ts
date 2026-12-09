import {
  type PromptContribution,
  PromptContributionSchema,
} from "@outer/gate/contracts/worker-instruction"
import { Effect, Schema } from "effect"

const SYSTEM_PROMPT_BYTE_BOUND = 131_072

export class InstructionCompilerError extends Schema.TaggedError<InstructionCompilerError>()(
  "InstructionCompilerError",
  {
    detail: Schema.Trim.check(Schema.isMinLength(1)),
  },
) {}

export type TrimmedSystemPrompt = {
  readonly shown: number
  readonly total: number
}

export type CompiledInstructions = {
  readonly sections: ReadonlyArray<PromptContribution>
  readonly trimmed: TrimmedSystemPrompt | null
}

function decodeSection(
  value: unknown,
): Effect.Effect<PromptContribution, InstructionCompilerError> {
  return Schema.decodeUnknownEffect(PromptContributionSchema, {
    onExcessProperty: "error",
  })(value).pipe(
    Effect.mapError(
      () =>
        new InstructionCompilerError({
          detail: "A system prompt section failed strict contract decoding.",
        }),
    ),
  )
}

function cutToBytes(text: string, bytes: number) {
  return new TextDecoder()
    .decode(new TextEncoder().encode(text).slice(0, bytes))
    .replace(/\uFFFD$/u, "")
    .trimEnd()
}

export function compileInstructionContributions(input: {
  readonly sections: ReadonlyArray<unknown>
  readonly byteBound?: number
}): Effect.Effect<CompiledInstructions, InstructionCompilerError> {
  return Effect.gen(function* () {
    const decoded = yield* Effect.forEach(input.sections, decodeSection)
    const bound = input.byteBound ?? SYSTEM_PROMPT_BYTE_BOUND
    const sections: PromptContribution[] = []
    let used = 0
    for (const section of decoded) {
      const content = section.content.trim()
      const bytes = new TextEncoder().encode(content).byteLength
      if (used + bytes > bound) {
        const cut = cutToBytes(content, bound - used)
        if (cut.length > 0) sections.push({ ...section, content: cut })
        return {
          sections,
          trimmed: { shown: sections.length, total: decoded.length },
        }
      }
      sections.push({ ...section, content })
      used += bytes
    }
    return { sections, trimmed: null }
  })
}
