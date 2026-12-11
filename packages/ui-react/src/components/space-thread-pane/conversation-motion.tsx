import { observeResize } from "#internal/observe-resize"

const SHRINK_HOLD_MS = 200
const MOUNT_SETTLE_MS = 250

export const PACED_HEIGHT = "data-outer-paced-height"

export const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.dataset.outerReduceMotion === "true"

const sentArrivalKeyframes = (x = 0, y = 0): Array<Keyframe> => [
  { transform: `translate(${x}px, ${y}px) scale(0.92)`, opacity: 0.65 },
  { transform: "translate(0, 0) scale(1)", opacity: 1 },
]

export const animateSentArrival = (element: Element, x = 0, y = 0) =>
  element.animate(sentArrivalKeyframes(x, y), {
    duration: 360,
    easing: "cubic-bezier(0.16, 1, 0.3, 1)",
  })

const restoreHitTesting = (element: HTMLElement) => {
  element.style.transform = "translateY(0)"
  requestAnimationFrame(() => {
    element.style.removeProperty("transform")
  })
}

export const stopConversationScroll = (scroller: HTMLElement) => {
  delete scroller.dataset.outerEasing
}

const anchorHolds = new WeakMap<HTMLElement, (element: HTMLElement) => void>()

export const holdConversationAnchor = (
  scroller: HTMLElement,
  element: HTMLElement,
) => {
  anchorHolds.get(scroller)?.(element)
}

export const easeConversationToBottom = (scroller: HTMLElement) => {
  if (scroller.scrollTop === 0 || scroller.dataset.outerEasing !== undefined)
    return
  if (prefersReducedMotion()) {
    scroller.scrollTop = 0
    return
  }
  const generation = String(performance.now())
  scroller.dataset.outerEasing = generation
  let previous: number | undefined
  const step = (now: number) => {
    if (scroller.dataset.outerEasing !== generation || !scroller.isConnected)
      return
    if (scroller.scrollTop >= -2) {
      scroller.scrollTop = 0
      stopConversationScroll(scroller)
      return
    }
    if (previous !== undefined && now > previous) {
      const before = scroller.scrollTop
      scroller.scrollTop *= Math.pow(
        0.78,
        Math.min(now - previous, 1000 / 60) / (1000 / 60),
      )
      if (scroller.scrollTop === before) {
        scroller.scrollTop = 0
        stopConversationScroll(scroller)
        return
      }
    }
    previous = now
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

export const observeConversationGrowth = (
  reading: HTMLElement,
  scroller: HTMLElement,
  following: () => boolean,
) => {
  let growthAnimation: Animation | undefined
  let mountSettled = false
  let lastWidth = reading.offsetWidth
  let lastViewportWidth = scroller.clientWidth
  let lastViewportHeight = scroller.clientHeight
  const bottomInset = () =>
    Number.parseFloat(getComputedStyle(scroller).paddingBottom) || 0
  let lastBottomInset = bottomInset()
  let viewportAnchors: ReadonlyArray<{
    readonly element: HTMLElement
    readonly top: number
    readonly contentTop: number
  }> = []
  const laidOut = (element: HTMLElement) =>
    element.isConnected && element.getClientRects().length > 0
  const readingOffset = () =>
    growthAnimation === undefined
      ? 0
      : new DOMMatrixReadOnly(getComputedStyle(reading).transform).m42
  const anchorTop = (element: HTMLElement) =>
    element.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top -
    readingOffset()
  const findFirstVisible = (
    rows: ReadonlyArray<HTMLElement>,
    visibleTop: number,
    viewportBottom: number,
  ) => {
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (rows[mid]!.getBoundingClientRect().bottom <= visibleTop) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < rows.length; i += 1) {
      const row = rows[i]!
      const bounds = row.getBoundingClientRect()
      if (bounds.top >= viewportBottom) break
      if (
        bounds.bottom > visibleTop &&
        row.firstElementChild?.checkVisibility({
          contentVisibilityAuto: true,
        }) !== false
      )
        return i
    }
    return -1
  }
  const findLastVisible = (
    rows: ReadonlyArray<HTMLElement>,
    visibleTop: number,
    viewportBottom: number,
  ) => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!
      const bounds = row.getBoundingClientRect()
      if (bounds.bottom <= visibleTop) break
      if (
        bounds.top < viewportBottom &&
        row.firstElementChild?.checkVisibility({
          contentVisibilityAuto: true,
        }) !== false
      )
        return i
    }
    return -1
  }
  let rememberFrame: number | undefined
  const rememberViewport = () => {
    const viewport = scroller.getBoundingClientRect()
    const visibleTop =
      viewport.top +
      Number.parseFloat(getComputedStyle(scroller).paddingTop || "0")
    const rows = Array.from(
      reading.querySelectorAll<HTMLElement>("[data-outer-message-id]"),
    )
    const at =
      rows.length === 0
        ? -1
        : following()
          ? findLastVisible(rows, visibleTop, viewport.bottom)
          : findFirstVisible(rows, visibleTop, viewport.bottom)
    const element =
      rows.length === 0 ? reading : at === -1 ? undefined : rows[at]
    const neighbours =
      at === -1
        ? []
        : [
            rows.slice(0, at).findLast(laidOut),
            rows.slice(at + 1).find(laidOut),
          ]
    const scrollTop = scroller.scrollTop
    viewportAnchors =
      element === undefined || viewport.height === 0
        ? []
        : [element, ...neighbours].flatMap((anchor) => {
            if (anchor === undefined) return []
            const top = anchorTop(anchor)
            return [{ element: anchor, top, contentTop: top + scrollTop }]
          })
  }
  const scheduleRemember = () => {
    if (rememberFrame !== undefined) return
    rememberFrame = requestAnimationFrame(() => {
      rememberFrame = undefined
      if (scroller.isConnected) rememberViewport()
    })
  }
  let settleTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => {
      settleTimer = undefined
      mountSettled = true
      if (scroller.isConnected) rememberViewport()
    },
    MOUNT_SETTLE_MS,
  )
  rememberViewport()
  scroller.addEventListener("scroll", scheduleRemember, { passive: true })
  let heldAnchor:
    | { readonly element: HTMLElement; readonly top: number }
    | undefined
  anchorHolds.set(scroller, (element) => {
    heldAnchor = { element, top: anchorTop(element) }
  })
  const measure = () => {
    const held = heldAnchor
    heldAnchor = undefined
    if (held !== undefined && laidOut(held.element)) {
      stopConversationScroll(scroller)
      growthAnimation?.cancel()
      growthAnimation = undefined
      const moved = anchorTop(held.element) - held.top
      if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved
      lastWidth = reading.offsetWidth
      lastViewportWidth = scroller.clientWidth
      lastViewportHeight = scroller.clientHeight
      lastBottomInset = bottomInset()
      rememberViewport()
      return
    }
    const shouldFollow = following()
    if (
      !shouldFollow &&
      (scroller.dataset.outerScrolling !== undefined ||
        scroller.dataset.outerSeeking !== undefined)
    ) {
      if (growthAnimation !== undefined) {
        growthAnimation.cancel()
        growthAnimation = undefined
      }
      scheduleRemember()
      return
    }
    const resized =
      reading.offsetWidth !== lastWidth ||
      scroller.clientWidth !== lastViewportWidth ||
      scroller.clientHeight !== lastViewportHeight
    lastWidth = reading.offsetWidth
    lastViewportWidth = scroller.clientWidth
    lastViewportHeight = scroller.clientHeight
    const inset = bottomInset()
    const insetShift = lastBottomInset - inset
    lastBottomInset = inset
    if (!mountSettled) {
      stopConversationScroll(scroller)
      growthAnimation?.cancel()
      growthAnimation = undefined
      if (shouldFollow) scroller.scrollTop = 0
      rememberViewport()
      return
    }
    const anchor = viewportAnchors.find(({ element }) => laidOut(element))
    const currentTop = anchor === undefined ? 0 : anchorTop(anchor.element)
    const contentShift =
      anchor === undefined
        ? 0
        : currentTop + scroller.scrollTop - anchor.contentTop
    const displacement = anchor === undefined ? 0 : currentTop - anchor.top
    const growth =
      anchor === undefined
        ? 0
        : shouldFollow
          ? displacement - insetShift
          : contentShift
    if (resized || reading.querySelector(`[${PACED_HEIGHT}]`) !== null) {
      stopConversationScroll(scroller)
      growthAnimation?.cancel()
      growthAnimation = undefined
      if (shouldFollow) scroller.scrollTop = 0
      else if (Math.abs(displacement) >= 0.5) scroller.scrollTop += displacement
    } else if (!shouldFollow) {
      growthAnimation?.cancel()
      growthAnimation = undefined
      if (Math.abs(growth) >= 0.5) scroller.scrollTop += growth
    } else if (Math.abs(growth) >= 0.5) {
      const before = scroller.scrollTop
      stopConversationScroll(scroller)
      scroller.scrollTop = 0
      const unapplied = growth - (scroller.scrollTop - before)
      const previousOffset = growthAnimation === undefined ? 0 : readingOffset()
      growthAnimation?.cancel()
      growthAnimation = undefined
      const offset = previousOffset - unapplied
      if (Math.abs(offset) > 1 && !prefersReducedMotion()) {
        const animation = reading.animate(
          [
            { transform: `translateY(${offset}px)` },
            { transform: "translateY(0)" },
          ],
          {
            duration: 360,
            delay: growth > 0 && offset < 0 ? SHRINK_HOLD_MS : 0,
            fill: "backwards",
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          },
        )
        growthAnimation = animation
        animation.onfinish = () => {
          if (growthAnimation === animation) growthAnimation = undefined
          restoreHitTesting(reading)
        }
        animation.oncancel = () => restoreHitTesting(reading)
      }
    }
    rememberViewport()
    if (shouldFollow && !resized) easeConversationToBottom(scroller)
  }
  const stopResize = observeResize([reading, scroller], measure)
  const mutations = new MutationObserver(measure)
  mutations.observe(reading, {
    childList: true,
    subtree: true,
    characterData: true,
  })
  mutations.observe(scroller, {
    attributes: true,
    attributeFilter: ["class", "style"],
  })
  return () => {
    stopResize()
    mutations.disconnect()
    anchorHolds.delete(scroller)
    scroller.removeEventListener("scroll", scheduleRemember)
    if (rememberFrame !== undefined) cancelAnimationFrame(rememberFrame)
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    growthAnimation?.cancel()
  }
}

const SHOWN_MESSAGES_KEPT = 4096
const shownMessages = new Set<string>()

export const markMessagesShown = (messageIds: ReadonlyArray<string>) => {
  for (const messageId of messageIds) shownMessages.add(messageId)
  for (const oldest of shownMessages) {
    if (shownMessages.size <= SHOWN_MESSAGES_KEPT) return
    shownMessages.delete(oldest)
  }
}

const rowMessageIds = (rows: ReadonlyArray<HTMLElement>) =>
  rows.flatMap(({ dataset: { outerMessageId } }) =>
    outerMessageId === undefined ? [] : [outerMessageId],
  )

const shownTaskRows = new Set<string>()

const taskRowMessageId = (taskRow: HTMLElement) =>
  taskRow.closest<HTMLElement>("[data-outer-message-id]")?.dataset
    .outerMessageId

const taskRowKey = (taskRow: HTMLElement) => {
  const messageId = taskRowMessageId(taskRow)
  const taskId = taskRow.dataset.outerTaskRow
  return messageId === undefined || taskId === undefined
    ? undefined
    : `${messageId}/${taskId}`
}

const markTaskRowsShown = (taskRows: ReadonlyArray<HTMLElement>) => {
  for (const taskRow of taskRows) {
    const key = taskRowKey(taskRow)
    if (key !== undefined) shownTaskRows.add(key)
  }
  for (const oldest of shownTaskRows) {
    if (shownTaskRows.size <= SHOWN_MESSAGES_KEPT) return
    shownTaskRows.delete(oldest)
  }
}

const addedRelevantNode = (records: ReadonlyArray<MutationRecord>): boolean => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (!(node instanceof HTMLElement)) continue
      if (
        node.dataset.outerMessageId !== undefined ||
        node.dataset.outerTaskRow !== undefined ||
        node.querySelector("[data-outer-message-id], [data-outer-task-row]") !==
          null
      )
        return true
    }
  }
  return false
}

export const observeReceivedMessages = (
  reading: HTMLElement,
  { repeatArrivals }: { readonly repeatArrivals: boolean },
) => {
  const messages = () =>
    Array.from(reading.querySelectorAll<HTMLElement>("[data-outer-message-id]"))
  const taskRows = () =>
    Array.from(reading.querySelectorAll<HTMLElement>("[data-outer-task-row]"))
  const present = messages()
  let tail = present.at(-1)?.dataset.outerMessageId
  markMessagesShown(rowMessageIds(present))
  markTaskRowsShown(taskRows())
  const animations = new Set<Animation>()
  const track = (animation: Animation) => {
    animations.add(animation)
    animation.onfinish = () => {
      animations.delete(animation)
    }
  }
  const observer = new MutationObserver((records) => {
    if (!addedRelevantNode(records)) return
    const rows = messages()
    const previous =
      tail === undefined
        ? -1
        : rows.findIndex((row) => row.dataset.outerMessageId === tail)
    const arrivals = (
      tail !== undefined && previous === -1 ? [] : rows.slice(previous + 1)
    ).filter(
      (row) =>
        repeatArrivals || !shownMessages.has(row.dataset.outerMessageId ?? ""),
    )
    const presentTaskRows = taskRows()
    const appearedTaskRows = presentTaskRows.filter((taskRow) => {
      const key = taskRowKey(taskRow)
      return (
        key !== undefined &&
        !shownTaskRows.has(key) &&
        shownMessages.has(taskRowMessageId(taskRow) ?? "")
      )
    })
    markMessagesShown(rowMessageIds(rows))
    markTaskRowsShown(presentTaskRows)
    tail = rows.at(-1)?.dataset.outerMessageId
    if (prefersReducedMotion() || reading.closest("[inert]") !== null) return
    for (const row of arrivals) {
      if (row.dataset.outerMessageDirection !== "received") continue
      const bubble = row.querySelector<HTMLElement>(
        "[data-outer-message-bubble]",
      )
      if (bubble === null) continue
      track(
        bubble.dataset.outerMessageBubble === "tasks"
          ? animateSentArrival(bubble)
          : bubble.animate(
              [
                { transform: "translateY(24px) scale(0.98)", opacity: 0 },
                { transform: "translateY(0) scale(1)", opacity: 1 },
              ],
              { duration: 360, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
            ),
      )
    }
    for (const taskRow of appearedTaskRows) track(animateSentArrival(taskRow))
  })
  observer.observe(reading, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    for (const animation of animations) animation.cancel()
  }
}
