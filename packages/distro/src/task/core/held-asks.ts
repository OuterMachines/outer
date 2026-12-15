import type { TaskRecord } from "@outer/gate/contracts/task"
import { Option, Schema } from "effect"

export const HELD_BY_METADATA_KEY = "heldBy"
export const PERSON_ONLY_ASK_KEY = "personOnly"
export const ASK_SHOWN_REASON = "Shown to the person."
const SHOWN_BY_METADATA_KEY = "shownBy"

const HeldBySchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  toldAt: Schema.NonEmptyString,
})
export type HeldBy = typeof HeldBySchema.Type

const ShownBySchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  at: Schema.NonEmptyString,
})
type ShownBy = typeof ShownBySchema.Type

const decodeHeldBy = Schema.decodeUnknownOption(HeldBySchema)
const decodeShownBy = Schema.decodeUnknownOption(ShownBySchema)

type Metadata = TaskRecord["metadata"]

export function heldByOf(metadata: Metadata): HeldBy | undefined {
  return metadata === undefined
    ? undefined
    : Option.getOrUndefined(decodeHeldBy(metadata[HELD_BY_METADATA_KEY]))
}

export function metadataHeldBy(
  metadata: Metadata,
  heldBy: HeldBy | undefined,
): NonNullable<Metadata> {
  const { [HELD_BY_METADATA_KEY]: _held, ...rest } = metadata ?? {}
  return heldBy === undefined
    ? rest
    : { ...rest, [HELD_BY_METADATA_KEY]: { ...heldBy } }
}

export function shownByOf(metadata: Metadata): ShownBy | undefined {
  return metadata === undefined
    ? undefined
    : Option.getOrUndefined(decodeShownBy(metadata[SHOWN_BY_METADATA_KEY]))
}

export function metadataShownBy(
  metadata: Metadata,
  shownBy: ShownBy,
): NonNullable<Metadata> {
  return {
    ...metadataHeldBy(metadata, undefined),
    [SHOWN_BY_METADATA_KEY]: { ...shownBy },
  }
}
