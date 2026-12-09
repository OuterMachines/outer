import type { TaskArtifactListing } from "@outer/gate/contracts/task"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { Effect, Option } from "effect"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

const ARTIFACT_TEXT_BYTES = 256 * 1024

const TEXT_MEDIA_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/markdown",
  "application/json",
])

export type HistoryArtifact = {
  readonly contentAddress: string
  readonly at: string
  readonly fileName: string | null
  readonly mediaType: string
  readonly summary: string
  readonly text: string
}

function artifactBody(listing: TaskArtifactListing) {
  return Effect.gen(function* () {
    if (
      !TEXT_MEDIA_TYPES.has(listing.mediaType) ||
      listing.byteLength > ARTIFACT_TEXT_BYTES
    )
      return ""
    const bytes = yield* (yield* ContentObjects)
      .read({
        contentAddress: listing.contentAddress,
        byteLength: listing.byteLength,
        maxByteLength: ARTIFACT_TEXT_BYTES,
      })
      .pipe(Effect.provide(NodeCrypto.layer), Effect.option)
    if (Option.isNone(bytes)) return ""
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes.value),
      catch: (cause) => cause,
    }).pipe(Effect.option)
    return Option.getOrElse(text, () => "")
  })
}

export function historyArtifactOf(listing: TaskArtifactListing) {
  return artifactBody(listing).pipe(
    Effect.map(
      (text): HistoryArtifact => ({
        contentAddress: listing.contentAddress,
        at: listing.listedAt,
        fileName: listing.fileName ?? null,
        mediaType: listing.mediaType,
        summary: redactCredentialTextForModel(listing.summary),
        text: redactCredentialTextForModel(text),
      }),
    ),
  )
}
