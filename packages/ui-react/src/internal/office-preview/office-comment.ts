export type OfficeCommentTarget = {
  readonly id: string
  readonly label: string
  readonly locate: () => DOMRect | undefined
}

export type OfficeCommentPicking = {
  readonly onHover: (target: OfficeCommentTarget | undefined) => void
  readonly onPick: (target: OfficeCommentTarget) => void
}

export type OfficePagePoint = {
  readonly index: number
  readonly row: HTMLDivElement
  readonly x: number
  readonly y: number
  readonly clientX: number
  readonly clientY: number
}

export type OfficePagePicker = {
  readonly hover: (point: OfficePagePoint | undefined) => void
  readonly pick: (point: OfficePagePoint) => void
}

const EXCERPT_LIMIT = 80

export const commentExcerpt = (text: string) => {
  const flat = text.replace(/\s+/gu, " ").trim()
  return flat.length > EXCERPT_LIMIT
    ? `“${flat.slice(0, EXCERPT_LIMIT - 1).trimEnd()}…”`
    : `“${flat}”`
}

export const commentTargetId = () => `office-comment-${crypto.randomUUID()}`

export const unionRect = (rects: Iterable<DOMRect>): DOMRect | undefined => {
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    if (rect.width <= 0 && rect.height <= 0) continue
    left = Math.min(left, rect.left)
    top = Math.min(top, rect.top)
    right = Math.max(right, rect.right)
    bottom = Math.max(bottom, rect.bottom)
  }
  return right > left && bottom > top
    ? new DOMRect(left, top, right - left, bottom - top)
    : undefined
}

export const pageFractionRect = (
  row: HTMLElement,
  box: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  },
) => {
  const rect = row.getBoundingClientRect()
  return new DOMRect(
    rect.left + box.left * rect.width,
    rect.top + box.top * rect.height,
    box.width * rect.width,
    box.height * rect.height,
  )
}

export type OfficeCommenting = {
  readonly session: number
  readonly onComment: (label: string, text: string) => void
  readonly onExit: () => void
}
