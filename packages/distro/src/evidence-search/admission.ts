import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Exit, Option } from "effect"
import {
  EVIDENCE_SEARCH_MAX_BODY_BYTES,
  EVIDENCE_SEARCH_MAX_TITLE_BYTES,
  type EvidenceSearchAdmittedContent,
} from "#outer/evidence-search/types"
import { assertNoRedactionLeaks } from "#outer/redaction/shared"
import {
  indexSearchDocument,
  removeEvidenceSearchDocument,
} from "#outer/search/search-index"

const EVIDENCE_SEARCH_ADMITTED_EVIDENCE_KINDS = [
  "fact",
  "artifact",
  "diagnostic",
] as const

const supportedTextMediaTypes = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/markdown",
])

export type EvidenceSearchInput = {
  readonly evidence: EvidenceRecord
  readonly content?: EvidenceSearchAdmittedContent
  readonly objectMediaType?: string
  readonly objectByteLength?: number
}

export function isSupportedEvidenceSearchTextMediaType(mediaType: string) {
  return supportedTextMediaTypes.has(mediaType)
}

function boundedEvidenceSearchTitle(value: string) {
  const encoder = new TextEncoder()
  if (encoder.encode(value).length <= EVIDENCE_SEARCH_MAX_TITLE_BYTES)
    return value
  const codePoints = Array.from(value)
  let lower = 0
  let upper = codePoints.length
  while (lower < upper) {
    const candidate = Math.ceil((lower + upper) / 2)
    if (
      encoder.encode(codePoints.slice(0, candidate).join("")).length <=
      EVIDENCE_SEARCH_MAX_TITLE_BYTES
    ) {
      lower = candidate
    } else {
      upper = candidate - 1
    }
  }
  return codePoints.slice(0, lower).join("").trimEnd()
}

function evidenceSearchContentFromRecord(
  evidence: EvidenceRecord,
): EvidenceSearchAdmittedContent {
  return {
    kind: "summary",
    title: boundedEvidenceSearchTitle(evidence.summary),
    body: evidence.summary,
  }
}

function contentMatchesEvidence(
  evidence: EvidenceRecord,
  content: EvidenceSearchAdmittedContent,
) {
  switch (content.kind) {
    case "summary":
      return evidence.kind !== "projection"
    case "artifact_text":
      return evidence.kind === "artifact"
  }
  return content satisfies never
}

function bodyOf(content: EvidenceSearchAdmittedContent) {
  switch (content.kind) {
    case "summary":
      return `${content.title ?? ""}\n${content.body}`
    case "artifact_text":
      return content.text
  }
  return content satisfies never
}

export function evidenceSearchText(input: EvidenceSearchInput) {
  return Effect.gen(function* () {
    const content =
      input.content ?? evidenceSearchContentFromRecord(input.evidence)
    if (
      input.evidence.visibility === "shared" ||
      !EVIDENCE_SEARCH_ADMITTED_EVIDENCE_KINDS.some(
        (kind) => kind === input.evidence.kind,
      ) ||
      !contentMatchesEvidence(input.evidence, content)
    )
      return Option.none<string>()
    if (content.kind === "artifact_text") {
      if (
        !supportedTextMediaTypes.has(content.mediaType) ||
        (input.objectMediaType !== undefined &&
          input.objectMediaType !== content.mediaType)
      )
        return Option.none<string>()
    } else if (
      input.objectMediaType !== undefined &&
      !supportedTextMediaTypes.has(input.objectMediaType)
    )
      return Option.none<string>()
    const body = bodyOf(content)
    if (
      new TextEncoder().encode(body).length > EVIDENCE_SEARCH_MAX_BODY_BYTES ||
      (input.objectByteLength ?? 0) > EVIDENCE_SEARCH_MAX_BODY_BYTES
    )
      return Option.none<string>()
    const leak = yield* assertNoRedactionLeaks({
      value: content,
    }).pipe(Effect.exit)
    return Exit.isFailure(leak)
      ? Option.none<string>()
      : Option.some(`${input.evidence.summary}\n${body}`)
  })
}

export function indexEvidenceSearch(
  input: EvidenceSearchInput & {
    readonly database: SqliteGatewayDatabaseService
  },
) {
  return Effect.gen(function* () {
    const text = yield* evidenceSearchText(input)
    if (Option.isNone(text)) {
      yield* removeEvidenceSearchDocument({
        database: input.database,
        taskId: input.evidence.taskId,
        evidenceId: input.evidence.evidenceId,
      })
      return false
    }
    yield* indexSearchDocument({
      database: input.database,
      document: {
        source: "evidence",
        kind: input.evidence.kind,
        taskId: input.evidence.taskId,
        evidenceId: input.evidence.evidenceId,
        at: input.evidence.createdAt,
      },
      text: text.value,
    })
    return true
  })
}
