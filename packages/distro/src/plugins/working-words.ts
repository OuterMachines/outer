type WorkingWordsMode = "append" | "replace"

type WorkingWordsServiceProjection = {
  readonly enabled?: boolean
  readonly globallyActive?: boolean
  readonly workingWords?: unknown
  readonly workingWordsMode?: unknown
}

function normalizeWorkingWords(value: unknown): string[] {
  if (!Schema.is(Schema.Array(Schema.Unknown))(value)) return []

  return value.flatMap((entry) => {
    if (!Schema.is(Schema.String)(entry)) return []
    const word = entry.trim()
    return word ? [word] : []
  })
}

function normalizeWorkingWordsMode(value: unknown): WorkingWordsMode {
  return Schema.is(Schema.Literal("replace"))(value) ? "replace" : "append"
}

export function workingWordsMetadataFields(
  value: Pick<
    WorkingWordsServiceProjection,
    "workingWords" | "workingWordsMode"
  >,
) {
  return {
    workingWords: normalizeWorkingWords(value.workingWords),
    workingWordsMode: normalizeWorkingWordsMode(value.workingWordsMode),
  }
}
import { Schema } from "effect"
