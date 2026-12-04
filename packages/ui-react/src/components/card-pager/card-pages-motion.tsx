import {
  PACED_HEIGHT,
  prefersReducedMotion,
} from "#components/space-thread-pane/conversation-motion"

const CARD = "[data-outer-card]"
const HEADING = "data-outer-card-heading"
const PAGER = "[data-outer-card-pager]"
const GHOST = "data-outer-card-ghost"

const EASING = "cubic-bezier(0.16, 1, 0.3, 1)"
const DURATION = 360
const LEAVE_DURATION = 120
const ENTER_DELAY = 90
const SLIDE = 18

type Painted = {
  readonly page: HTMLElement
  readonly index: number
  readonly kind: string | undefined
  readonly look: HTMLElement | undefined
  readonly pagerTop: number
  width: number
  height: number
}

const shownPage = (pages: HTMLElement) => {
  const entries = Array.from(pages.children)
  const index = entries.findIndex((entry) => !entry.hasAttribute("hidden"))
  const page = entries[index]
  return page instanceof HTMLElement ? { page, index } : undefined
}

const cardOf = (page: HTMLElement) => page.querySelector<HTMLElement>(CARD)

const lookOf = (card: HTMLElement) => {
  const look = card.cloneNode(true)
  if (!(look instanceof HTMLElement)) return undefined
  look.querySelector(`[${GHOST}]`)?.remove()
  return look
}

const paint = (pages: HTMLElement): Painted | undefined => {
  const shown = shownPage(pages)
  if (shown === undefined) return undefined
  const card = cardOf(shown.page)
  return {
    ...shown,
    kind: card?.dataset.outerCard,
    look: card === null ? undefined : lookOf(card),
    pagerTop: pagerTop(card),
    width: card?.offsetWidth ?? 0,
    height: card?.offsetHeight ?? 0,
  }
}

const pagerTop = (card: HTMLElement | null) => {
  const pager = card?.querySelector(PAGER)
  return card === null || pager === null || pager === undefined
    ? 0
    : pager.getBoundingClientRect().top - card.getBoundingClientRect().top
}

const ghostOf = (look: HTMLElement, width: number, sameCard: boolean) => {
  const ghost = look
  ghost.setAttribute(GHOST, "")
  delete ghost.dataset.outerCard
  ghost.removeAttribute("aria-label")
  ghost.setAttribute("aria-hidden", "true")
  ghost.inert = true
  for (const element of ghost.querySelectorAll("[id]"))
    element.removeAttribute("id")
  const still = ghost.querySelector<HTMLElement>(
    sameCard ? `[${HEADING}]` : PAGER,
  )
  if (still !== null) still.style.visibility = "hidden"
  Object.assign(ghost.style, {
    position: "absolute",
    top: "-1px",
    left: "-1px",
    width: `${width}px`,
    height: "auto",
    overflow: "visible",
    borderColor: "transparent",
    background: "none",
    boxShadow: "none",
    pointerEvents: "none",
  })
  return ghost
}

const movingParts = (card: HTMLElement, sameCard: boolean) =>
  Array.from(card.children).flatMap((part) =>
    !part.hasAttribute(HEADING)
      ? [part]
      : sameCard
        ? []
        : Array.from(part.children).filter((child) => !child.matches(PAGER)),
  )

const resize = (
  card: HTMLElement,
  from: Painted,
  height: number,
  kept: ReadonlyArray<Animation>,
  ghost: HTMLElement | undefined,
) => {
  card.style.position = "relative"
  card.style.overflow = "clip"
  if (Math.abs(height - from.height) >= 1) card.setAttribute(PACED_HEIGHT, "")
  const resizing = card.animate(
    [{ height: `${from.height}px` }, { height: `${height}px` }],
    { duration: DURATION, easing: EASING },
  )
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    for (const animation of [resizing, ...kept]) animation.cancel()
    ghost?.remove()
    card.style.removeProperty("position")
    card.style.removeProperty("overflow")
    card.removeAttribute(PACED_HEIGHT)
  }
  resizing.onfinish = end
  return end
}

const handOff = (from: Painted, to: HTMLElement, direction: number) => {
  to.animate([{ pointerEvents: "none" }, { pointerEvents: "none" }], DURATION)
  if (
    from.look === undefined ||
    from.height === 0 ||
    prefersReducedMotion() ||
    to.closest("[inert]") !== null
  )
    return () => undefined
  const height = to.offsetHeight
  const sameCard = direction === 0
  const parts = movingParts(to, sameCard)
  const pagerShift = from.pagerTop - pagerTop(to)
  const ghost = ghostOf(from.look, from.width, sameCard)
  to.append(ghost)
  const leaving = ghost.animate(
    [
      { transform: "none", opacity: 1 },
      { transform: `translateX(${-direction * SLIDE}px)`, opacity: 0 },
    ],
    { duration: LEAVE_DURATION, easing: "ease-out", fill: "forwards" },
  )
  const entering = parts.map((part) =>
    part.animate(
      [
        { transform: `translateX(${direction * SLIDE}px)`, opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      {
        duration: DURATION - ENTER_DELAY,
        delay: ENTER_DELAY,
        easing: EASING,
        fill: "backwards",
      },
    ),
  )
  const pager = to.querySelector(PAGER)
  if (pager !== null && Math.abs(pagerShift) >= 1)
    entering.push(
      pager.animate(
        [{ transform: `translateY(${pagerShift}px)` }, { transform: "none" }],
        { duration: DURATION, easing: EASING },
      ),
    )
  return resize(to, from, height, [leaving, ...entering], ghost)
}

const keepPace = (from: Painted, to: HTMLElement) =>
  resize(to, from, to.offsetHeight, [], undefined)

export const observeCardPages = (pages: HTMLElement | null) => {
  if (pages === null) return undefined
  let painted = paint(pages)
  let sized: HTMLElement | undefined
  let frame: number | undefined
  let end = () => {}
  const sizes = new ResizeObserver(() => {
    if (
      painted === undefined ||
      sized === undefined ||
      sized.offsetHeight === 0
    )
      return
    painted.width = sized.offsetWidth
    painted.height = sized.offsetHeight
  })
  const size = () => {
    const card = painted === undefined ? null : cardOf(painted.page)
    if (card === (sized ?? null)) return
    sizes.disconnect()
    sized = card ?? undefined
    if (card !== null) sizes.observe(card)
  }
  const repaint = () => {
    frame = undefined
    painted = paint(pages)
    size()
  }
  const follow = () => {
    const before = painted
    const shown = shownPage(pages)
    const card = shown === undefined ? null : cardOf(shown.page)
    if (before !== undefined && shown !== undefined && card !== null) {
      const changed =
        shown.page !== before.page || card.dataset.outerCard !== before.kind
      const replaced =
        card !== sized && (sized?.hasAttribute(PACED_HEIGHT) ?? false)
      if (changed || replaced) {
        end()
        painted = paint(pages)
        end = changed
          ? handOff(before, card, Math.sign(shown.index - before.index))
          : keepPace(before, card)
        size()
      }
    }
    frame ??= requestAnimationFrame(repaint)
  }
  const mutations = new MutationObserver(follow)
  mutations.observe(pages, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "data-outer-card", "class", "value"],
  })
  size()
  return () => {
    mutations.disconnect()
    sizes.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    end()
  }
}
