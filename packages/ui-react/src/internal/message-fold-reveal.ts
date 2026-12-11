export const MESSAGE_FOLD_FADE_HEIGHT = 56
export const MESSAGE_UNFOLD_EVENT = "outer-message-unfold"

export const unfoldAroundRange = (range: Range) => {
  const fold = range.startContainer.parentElement?.closest<HTMLElement>(
    "[data-outer-message-fold='closed']",
  )
  const shown = fold?.firstElementChild
  if (fold === null || fold === undefined) return false
  if (shown === null || shown === undefined) return false
  const lastShown =
    shown.getBoundingClientRect().bottom - MESSAGE_FOLD_FADE_HEIGHT
  if (range.getBoundingClientRect().bottom <= lastShown) return false
  fold.dispatchEvent(new CustomEvent(MESSAGE_UNFOLD_EVENT))
  return true
}
