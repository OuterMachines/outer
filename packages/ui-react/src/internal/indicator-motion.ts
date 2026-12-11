type IndicatorMotion = "smooth" | "stepped" | "still"

const STEP_INTERVAL_MS = 250
const REDUCE_MOTION_ATTRIBUTE = "data-outer-reduce-motion"

const indicators = new Map<Element, IndicatorMotion>()
let preferenceObserver: MutationObserver | undefined
let systemReduceMotion: MediaQueryList | undefined
let stepClock: ReturnType<typeof setInterval> | undefined

const reduceMotion = () =>
  systemReduceMotion?.matches === true ||
  document.documentElement.getAttribute(REDUCE_MOTION_ATTRIBUTE) === "true"

const currentMotion = (): IndicatorMotion =>
  document.visibilityState !== "visible" || reduceMotion()
    ? "still"
    : document.hasFocus()
      ? "smooth"
      : "stepped"

const loopingAnimations = (element: Element) =>
  element
    .getAnimations({ subtree: true })
    .filter(
      (animation) => animation.effect?.getTiming().iterations === Infinity,
    )

const step = () => {
  const now = performance.now()
  for (const [element, motion] of indicators) {
    if (motion !== "stepped") continue
    for (const animation of loopingAnimations(element)) {
      if (animation.playState !== "paused") animation.pause()
      animation.currentTime = now
    }
  }
}

const stopStepClock = () => {
  if (stepClock === undefined) return
  clearInterval(stepClock)
  stepClock = undefined
}

const applyMotion = (element: Element, motion: IndicatorMotion) => {
  if (indicators.get(element) === motion) return
  indicators.set(element, motion)
  for (const animation of loopingAnimations(element)) {
    if (motion === "smooth") animation.play()
    else animation.pause()
  }
}

let focusTimer: ReturnType<typeof setTimeout> | undefined

const clearFocusTimer = () => {
  if (focusTimer !== undefined) {
    clearTimeout(focusTimer)
    focusTimer = undefined
  }
}

const applyAll = () => {
  if (indicators.size === 0) {
    stopStepClock()
    return
  }
  const motion = currentMotion()
  for (const element of indicators.keys()) applyMotion(element, motion)
  if (motion !== "stepped") stopStepClock()
  else if (stepClock === undefined)
    stepClock = setInterval(step, STEP_INTERVAL_MS)
  step()
}

const applyAfterFocusMoves = () => {
  clearFocusTimer()
  focusTimer = setTimeout(() => {
    focusTimer = undefined
    applyAll()
  }, 0)
}

const startWatching = () => {
  systemReduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
  systemReduceMotion.addEventListener("change", applyAll)
  document.addEventListener("visibilitychange", applyAll)
  window.addEventListener("focus", applyAfterFocusMoves)
  window.addEventListener("blur", applyAfterFocusMoves)
  preferenceObserver = new MutationObserver(applyAll)
  preferenceObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [REDUCE_MOTION_ATTRIBUTE],
  })
}

const stopWatching = () => {
  clearFocusTimer()
  stopStepClock()
  systemReduceMotion?.removeEventListener("change", applyAll)
  systemReduceMotion = undefined
  document.removeEventListener("visibilitychange", applyAll)
  window.removeEventListener("focus", applyAfterFocusMoves)
  window.removeEventListener("blur", applyAfterFocusMoves)
  preferenceObserver?.disconnect()
  preferenceObserver = undefined
}

export const followIndicatorMotion = (element: Element | null) => {
  if (element === null) return undefined
  if (indicators.size === 0) startWatching()
  indicators.set(element, "smooth")
  applyAll()
  return () => {
    if (!indicators.delete(element)) return
    if (indicators.size === 0) stopWatching()
  }
}
