import type { TaskArtifactListing } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { ContentObjects } from "#outer/content-objects/content-objects"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  type EvidenceSearchInput,
  evidenceSearchText,
  isSupportedEvidenceSearchTextMediaType,
} from "#outer/evidence-search/admission"
import { EVIDENCE_SEARCH_MAX_BODY_BYTES } from "#outer/evidence-search/types"
import {
  readTaskArtifactListings,
  taskArtifactEvidenceRecord,
} from "#outer/task/artifacts/task-artifacts"

export function taskArtifactSearchInput(listing: TaskArtifactListing) {
  return Effect.gen(function* () {
    const withMediaType: EvidenceSearchInput = {
      evidence: taskArtifactEvidenceRecord(listing),
      objectMediaType: listing.mediaType,
    }
    if (!isSupportedEvidenceSearchTextMediaType(listing.mediaType))
      return withMediaType
    if (listing.byteLength > EVIDENCE_SEARCH_MAX_BODY_BYTES)
      return { ...withMediaType, objectByteLength: listing.byteLength }
    const text = yield* (yield* ContentObjects)
      .read({
        contentAddress: listing.contentAddress,
        byteLength: listing.byteLength,
        maxByteLength: EVIDENCE_SEARCH_MAX_BODY_BYTES,
      })
      .pipe(
        Effect.flatMap((bytes) =>
          Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            catch: (cause) => cause,
          }),
        ),
        Effect.option,
      )
    if (Option.isNone(text)) return withMediaType
    return {
      ...withMediaType,
      content: {
        kind: "artifact_text" as const,
        mediaType: listing.mediaType,
        text: text.value,
      },
      objectByteLength: new TextEncoder().encode(text.value).length,
    }
  })
}

export type SearchableTaskArtifact = {
  readonly evidence: EvidenceSearchInput["evidence"]
  readonly text: string
}

export function searchableTaskArtifact(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly contentAddress: string
}) {
  return Effect.gen(function* () {
    const listing = (yield* readTaskArtifactListings(input)).find(
      (item) => item.contentAddress === input.contentAddress,
    )
    if (listing === undefined) return Option.none<SearchableTaskArtifact>()
    const searched = yield* taskArtifactSearchInput(listing)
    return Option.map(
      yield* evidenceSearchText(searched),
      (text): SearchableTaskArtifact => ({ evidence: searched.evidence, text }),
    )
  })
}
