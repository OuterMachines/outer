import {
  FOUND_CURRENT_HIGHLIGHT,
  FOUND_HIGHLIGHT,
  findPatternOf,
  highlightNamed,
  type FindEngine,
  type FoundCount,
} from "#internal/found-text"

export const FIND_BAR_MARK = "data-outer-find-bar"

const FIND_ROOT_MARK = "data-outer-find-root"
const FIND_PAGE_MARK = "data-outer-find-page"
const BLOCK_BREAK = "\u0001"
const FOUND_PAINTED_MOST = 2000
const FOUND_VIEW_TOP = 72
const FOUND_VIEW_INSET = 24
const FIND_BAR_WIDTH = 360
const FIND_BAR_NARROWEST = 260
const FIND_BAR_INSET = 16
const ROOT_INSET_TOP = 12
const PAGE_INSET_TOP = 56
const UNSEARCHED = `[${FIND_BAR_MARK}], script, style, [aria-hidden="true"]`

export type FindKind = "conversation" | "page"

export interface FindRegionOffer {
  readonly anchor: HTMLElement
  readonly kind: FindKind
  readonly label: string
  readonly insetTop: number
  readonly more: boolean
  readonly engine: FindEngine
  readonly available: () => boolean
  readonly onMove: () => void
}

export interface FindTarget {
  readonly host: HTMLElement
  readonly anchor: HTMLElement
  readonly kind: FindKind
  readonly insetTop: number
  readonly label: string
  readonly engine: FindEngine
  readonly region: HTMLElement | undefined
}

interface FindPresenter {
  readonly present: (target: FindTarget) => void
  readonly dismiss: (region: HTMLElement) => void
}

interface TextIndex {
  readonly text: string
  readonly nodes: ReadonlyArray<Text>
  readonly starts: ReadonlyArray<number>
}

interface FoundSpan {
  readonly from: number
  readonly to: number
}

const NOTHING_FOUND: ReadonlyArray<FoundSpan> = []

const indexTextOf = (root: HTMLElement): TextIndex => {
  const shown = new Map<Element, boolean>()
  const blocks = new Map<Element, Element>()
  const isShown = (element: Element) => {
    const held = shown.get(element)
    if (held !== undefined) return held
    const visible = element.checkVisibility({ visibilityProperty: true })
    shown.set(element, visible)
    return visible
  }
  const blockOf = (element: Element): Element => {
    const held = blocks.get(element)
    if (held !== undefined) return held
    const display = getComputedStyle(element).display
    const parent = element.parentElement
    const block =
      (display === "inline" || display === "contents") &&
      parent !== null &&
      root.contains(parent)
        ? blockOf(parent)
        : element
    blocks.set(element, block)
    return block
  }
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) =>
      node instanceof Element
        ? node.matches(UNSEARCHED) || !node.checkVisibility()
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_ACCEPT,
  )
  const nodes: Array<Text> = []
  const starts: Array<number> = []
  let text = ""
  let block: Element | undefined
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!(node instanceof Text) || parent === null || node.data === "") continue
    if (!isShown(parent)) continue
    const within = blockOf(parent)
    if (block !== undefined && within !== block) text += BLOCK_BREAK
    block = within
    starts.push(text.length)
    nodes.push(node)
    text += node.data
  }
  return { text, nodes, starts }
}

const nodeAt = (index: TextIndex, offset: number) => {
  let low = 0
  let high = index.starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if ((index.starts[middle] ?? Infinity) <= offset) low = middle
    else high = middle - 1
  }
  return low
}

const rangeOf = (index: TextIndex, span: FoundSpan | undefined) => {
  if (span === undefined) return undefined
  const first = nodeAt(index, span.from)
  const last = nodeAt(index, span.to - 1)
  const start = index.nodes[first]
  const end = index.nodes[last]
  const startFrom = index.starts[first]
  const endFrom = index.starts[last]
  if (
    start === undefined ||
    end === undefined ||
    startFrom === undefined ||
    endFrom === undefined ||
    !start.isConnected ||
    !end.isConnected ||
    span.from - startFrom > start.data.length ||
    span.to - endFrom > end.data.length
  )
    return undefined
  const range = start.ownerDocument.createRange()
  range.setStart(start, span.from - startFrom)
  range.setEnd(end, span.to - endFrom)
  return range
}

const bringIntoView = (range: Range) => {
  for (
    let element = range.startContainer.parentElement;
    element !== null;
    element = element.parentElement
  ) {
    const tall = element.scrollHeight > element.clientHeight + 1
    const wide = element.scrollWidth > element.clientWidth + 1
    if (!tall && !wide) continue
    const style = getComputedStyle(element)
    const box = range.getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    if (
      tall &&
      /auto|scroll/u.test(style.overflowY) &&
      (box.top < bounds.top + FOUND_VIEW_TOP ||
        box.bottom > bounds.bottom - FOUND_VIEW_INSET)
    )
      element.scrollTop +=
        box.top + box.height / 2 - (bounds.top + bounds.height / 2)
    if (
      wide &&
      /auto|scroll/u.test(style.overflowX) &&
      (box.left < bounds.left + FOUND_VIEW_INSET ||
        box.right > bounds.right - FOUND_VIEW_INSET)
    )
      element.scrollLeft +=
        box.left + box.width / 2 - (bounds.left + bounds.width / 2)
  }
}

const inFindBar = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest(
    `[${FIND_BAR_MARK}]`,
  ) != null

const findInElement = (root: HTMLElement): FindEngine => {
  let index: TextIndex | undefined
  let pattern: RegExp | undefined
  let listener: ((found: FoundCount) => void) | undefined
  let spans = NOTHING_FOUND
  let current = -1
  let painted: Array<Range> = []
  let frame: number | undefined
  const paint = () => {
    const every = highlightNamed(FOUND_HIGHLIGHT)
    const chosen = highlightNamed(FOUND_CURRENT_HIGHLIGHT)
    if (every === undefined || chosen === undefined) return
    for (const range of painted) {
      every.delete(range)
      chosen.delete(range)
    }
    painted = []
    if (index === undefined) return
    const from = Math.max(0, current - FOUND_PAINTED_MOST / 2)
    const until = Math.min(spans.length, from + FOUND_PAINTED_MOST)
    for (let at = from; at < until; at += 1) {
      const range = rangeOf(index, spans[at])
      if (range === undefined) continue
      const highlight = at === current ? chosen : every
      highlight.add(range)
      painted.push(range)
    }
  }
  const firstInView = (held: TextIndex) => {
    const top = Math.max(root.getBoundingClientRect().top, 0)
    let low = 0
    let high = spans.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      const box = rangeOf(held, spans[middle])?.getBoundingClientRect()
      if (box !== undefined && box.bottom >= top) high = middle
      else low = middle + 1
    }
    const box = rangeOf(held, spans[low])?.getBoundingClientRect()
    return box !== undefined && box.bottom >= top ? low : 0
  }
  const bring = () => {
    const range =
      index === undefined ? undefined : rangeOf(index, spans[current])
    if (range !== undefined) bringIntoView(range)
  }
  const refresh = (from: "view" | "held") => {
    if (pattern === undefined) {
      spans = NOTHING_FOUND
      current = -1
      paint()
      return
    }
    const held = index ?? indexTextOf(root)
    index = held
    spans = Array.from(held.text.matchAll(pattern)).flatMap((match) =>
      match[0].length === 0
        ? []
        : [{ from: match.index, to: match.index + match[0].length }],
    )
    current =
      spans.length === 0
        ? -1
        : from === "view"
          ? firstInView(held)
          : Math.min(Math.max(current, 0), spans.length - 1)
    listener?.({ count: spans.length, position: current + 1 })
    paint()
    if (from === "view") bring()
  }
  const changed = new MutationObserver((records) => {
    if (records.every((record) => inFindBar(record.target))) return
    index = undefined
    if (frame !== undefined || pattern === undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      refresh("held")
    })
  })
  return {
    search: (query, nextListener) => {
      listener = nextListener
      pattern = findPatternOf(query, "page")
      changed.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
      })
      if (pattern === undefined) nextListener({ count: 0, position: 0 })
      refresh("view")
    },
    step: (direction) => {
      if (index === undefined) refresh("held")
      if (spans.length === 0) return
      current =
        (current + (direction === "down" ? 1 : -1) + spans.length) %
        spans.length
      listener?.({ count: spans.length, position: current + 1 })
      paint()
      bring()
    },
    end: () => {
      changed.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      pattern = undefined
      listener = undefined
      refresh("held")
    },
  }
}

const regions = new Map<HTMLElement, FindRegionOffer>()
const barTargets = new WeakMap<Element, FindTarget>()
let presenter: FindPresenter | undefined
let touched: Element | null = null

const rememberPointed = (event: PointerEvent) => {
  touched = event.target instanceof Element ? event.target : null
}

const rememberTyped = (event: KeyboardEvent) => {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    ["Meta", "Control", "Alt", "Shift"].includes(event.key)
  )
    return
  touched = event.target instanceof Element ? event.target : null
}

export const findRegionOffer = (region: HTMLElement | undefined) =>
  region === undefined ? undefined : regions.get(region)

export const offerFindRegion = (
  region: HTMLElement,
  offer: FindRegionOffer,
) => {
  regions.set(region, offer)
  return () => {
    if (regions.get(region) !== offer) return
    regions.delete(region)
    requestAnimationFrame(() => {
      if (!regions.has(region)) presenter?.dismiss(region)
    })
  }
}

export const dismissFind = (region: HTMLElement) => presenter?.dismiss(region)

export const presentFind = (next: FindPresenter) => {
  presenter = next
  document.addEventListener("pointerdown", rememberPointed, true)
  document.addEventListener("keydown", rememberTyped, true)
  return () => {
    if (presenter !== next) return
    presenter = undefined
    touched = null
    document.removeEventListener("pointerdown", rememberPointed, true)
    document.removeEventListener("keydown", rememberTyped, true)
  }
}

export const holdFindBar = (
  bar: HTMLElement,
  target: FindTarget,
  paintClasses: ReadonlyArray<string>,
  close: () => void,
) => {
  const page = bar.ownerDocument.documentElement
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  const place = () => {
    const anchor = target.anchor.getBoundingClientRect()
    const left = Math.max(anchor.left, 0)
    const right = Math.min(anchor.right, page.clientWidth)
    const width = Math.max(
      Math.min(
        FIND_BAR_WIDTH,
        Math.max(right - left - 2 * FIND_BAR_INSET, FIND_BAR_NARROWEST),
        page.clientWidth - 2 * FIND_BAR_INSET,
      ),
      0,
    )
    const start = Math.max(right - FIND_BAR_INSET - width, FIND_BAR_INSET)
    bar.style.width = `${width}px`
    bar.style.left = "0px"
    bar.style.top = "0px"
    const origin = bar.getBoundingClientRect()
    bar.style.left = `${start - origin.left}px`
    bar.style.top = `${Math.max(anchor.top, 0) + target.insetTop - origin.top}px`
  }
  barTargets.set(bar, target)
  page.classList.add(...paintClasses)
  place()
  const resized = new ResizeObserver(place)
  resized.observe(target.anchor)
  window.addEventListener("resize", place)
  bar.addEventListener("keydown", closeOnEscape)
  return () => {
    resized.disconnect()
    window.removeEventListener("resize", place)
    bar.removeEventListener("keydown", closeOnEscape)
    page.classList.remove(...paintClasses)
    barTargets.delete(bar)
  }
}

const regionHolding = (front: HTMLElement, hint: Element) => {
  let innermost: HTMLElement | undefined
  for (const [region, offer] of regions) {
    if (
      !region.isConnected ||
      !front.contains(region) ||
      !region.contains(hint) ||
      !offer.available()
    )
      continue
    if (innermost === undefined || innermost.contains(region))
      innermost = region
  }
  return innermost
}

const findTargetIn = (page: Document, asked: Element | null): FindTarget => {
  const focused =
    page.activeElement instanceof HTMLElement &&
    page.activeElement !== page.body
      ? page.activeElement
      : null
  const front =
    focused?.closest<HTMLElement>("dialog:modal") ??
    Array.from(page.querySelectorAll<HTMLElement>("dialog:modal")).at(-1) ??
    page.body
  const bounds =
    front === page.body
      ? new DOMRect(
          0,
          0,
          page.documentElement.clientWidth,
          page.documentElement.clientHeight,
        )
      : front.getBoundingClientRect()
  const hints = [
    asked,
    front === page.body ? focused : null,
    touched,
    page.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    ),
  ].filter(
    (hint): hint is Element =>
      hint !== null && hint.isConnected && front.contains(hint),
  )
  for (const hint of hints) {
    const region = regionHolding(front, hint)
    const offer = findRegionOffer(region)
    if (region !== undefined && offer !== undefined)
      return {
        host: front,
        anchor: offer.anchor,
        kind: offer.kind,
        insetTop: offer.insetTop,
        label: offer.label,
        engine: offer.engine,
        region,
      }
    const root = hint.closest<HTMLElement>(`[${FIND_ROOT_MARK}]`)
    if (root !== null)
      return {
        host: front,
        anchor: root,
        kind: "page",
        insetTop: ROOT_INSET_TOP,
        label: "Find",
        engine: findInElement(root),
        region: undefined,
      }
  }
  const whole =
    hints
      .map((hint) => hint.closest<HTMLElement>(`[${FIND_PAGE_MARK}]`))
      .find((marked) => marked !== null) ?? front
  return {
    host: front,
    anchor: whole,
    kind: "page",
    insetTop: PAGE_INSET_TOP,
    label: "Find",
    engine: findInElement(whole),
    region: undefined,
  }
}

const selectFindInput = (bar: Element) => {
  const input = bar.querySelector("input")
  input?.focus({ preventScroll: true })
  input?.select()
}

export const openFind = (asked?: Element) => {
  if (presenter === undefined) return
  const bar = document.querySelector(`[${FIND_BAR_MARK}]`)
  const held = bar === null ? undefined : barTargets.get(bar)
  if (
    bar !== null &&
    held !== undefined &&
    held.anchor.isConnected &&
    bar.contains(document.activeElement)
  ) {
    selectFindInput(bar)
    return
  }
  const target = findTargetIn(document, asked ?? null)
  if (
    bar !== null &&
    held !== undefined &&
    held.anchor === target.anchor &&
    held.host === target.host
  ) {
    selectFindInput(bar)
    return
  }
  presenter.present(target)
}
