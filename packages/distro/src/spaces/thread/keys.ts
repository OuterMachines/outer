import type { SpaceThreadCursor } from "@outer/gate/contracts/space-thread"

export function settlementThreadRowId(taskId: string) {
  return `settlement:${taskId}`
}

export function askVoiceRowId(interactionId: string) {
  return `ask:${interactionId}`
}

export function voiceCursorFor(input: {
  readonly at: string
  readonly rowId: string
}): SpaceThreadCursor {
  const parsed = Date.parse(input.at)
  return {
    revision: 1,
    ordinal: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0,
    tieBreaker: input.rowId,
  }
}

export function compareVoiceCursors(
  left: SpaceThreadCursor,
  right: SpaceThreadCursor,
) {
  if (left.ordinal !== right.ordinal)
    return left.ordinal < right.ordinal ? -1 : 1
  if (left.tieBreaker !== right.tieBreaker)
    return left.tieBreaker < right.tieBreaker ? -1 : 1
  return 0
}
