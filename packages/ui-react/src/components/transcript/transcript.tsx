import { ConversationScrollerContext } from "#components/space-thread-pane/conversation-scroller-context"
import { styles as s0 } from "#components/transcript/transcript.stylex"
import {
  FOUND_CURRENT_HIGHLIGHT,
  FOUND_HIGHLIGHT,
  findPatternOf,
  highlightNamed,
  type FindEngine,
  type FoundCount,
} from "#internal/found-text"
import { unfoldAroundRange } from "#internal/message-fold-reveal"
import * as stylex from "@stylexjs/stylex"
import {
  type DependencyList,
  memo,
  type ReactNode,
  use,
  useCallback,
  useState,
} from "react"
import { flushSync } from "react-dom"

export function Transcript({
  children,
  label,
  gap = 20,
}: {
  readonly children: ReactNode
  readonly label: string
  readonly gap?: number
}) {
  return (
    <div
      {...stylex.props(s0.transcript, s0.gap(gap))}
      role="log"
      aria-label={label}
      aria-live="polite"
      aria-relevant="additions"
    >
      {children}
    </div>
  )
}

export interface TranscriptRowSpec {
  readonly rowId: string
  readonly messageIds: string
  readonly searchText: string
  readonly estimatedHeight: number
  readonly inputs: DependencyList
  readonly render: () => ReactNode
}

const ROW_MOUNT_MARGIN = 1600
const ROW_KEEP_MARGIN = 3200
const ROW_HEIGHTS_KEPT = 20_000
const ROW_WORK_AHEAD_MS = 4
const ROW_WORK_IN_VIEW_MS = 12
const ROWS_BEHIND_WEIGHT = 4
const PASSING_VIEWPORTS_PER_SECOND = 6
const SPEED_SAMPLE_GAP_MS = 250
const TAIL_ROWS_MOST = 48
const FOUND_SETTLE_FRAMES = 40
const FOUND_VIEW_INSET = 24
const NO_ROWS_MOUNTED: ReadonlySet<string> = new Set()
const NO_ROWS_FOUND: ReadonlyArray<string> = []

const foundRangesIn = (row: HTMLElement, pattern: RegExp) => {
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const pieces: Array<{ readonly node: Node; readonly from: number }> = []
  let text = ""
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    pieces.push({ node, from: text.length })
    text += node.nodeValue ?? ""
  }
  let cursor = 0
  const pieceAt = (offset: number) => {
    while ((pieces[cursor + 1]?.from ?? Infinity) <= offset) cursor += 1
    return pieces[cursor]
  }
  return Array.from(text.matchAll(pattern)).flatMap((match) => {
    const start = pieceAt(match.index)
    const end = pieceAt(match.index + match[0].length - 1)
    if (start === undefined || end === undefined || match[0].length === 0)
      return []
    const range = row.ownerDocument.createRange()
    range.setStart(start.node, match.index - start.from)
    range.setEnd(end.node, match.index + match[0].length - end.from)
    return [range]
  })
}

const rowHeights = new Map<string, number>()

const rememberRowHeight = (rowId: string, height: number) => {
  if (rowHeights.size >= ROW_HEIGHTS_KEPT && !rowHeights.has(rowId))
    rowHeights.clear()
  rowHeights.set(rowId, height)
}

const rowHeightOf = (row: TranscriptRowSpec) =>
  rowHeights.get(row.rowId) ?? row.estimatedHeight

const rowInUse = (row: HTMLElement) => {
  const focused = row.ownerDocument.activeElement
  if (focused !== null && focused !== row && row.contains(focused)) return true
  const selection = row.ownerDocument.getSelection()
  if (
    selection !== null &&
    !selection.isCollapsed &&
    selection.containsNode(row, true)
  )
    return true
  return Array.from(
    row.querySelectorAll<HTMLMediaElement>("video, audio"),
  ).some((media) => !media.paused)
}

const rowHoldsMessage = (row: TranscriptRowSpec, messageId: string) =>
  row.messageIds === messageId ||
  (row.messageIds.includes(" ") &&
    row.messageIds.split(" ").includes(messageId))

interface ShownRow {
  readonly index: number
  readonly gapFrom: number
  readonly gapHeight: number
}

interface RowLayout {
  readonly shown: ReadonlyArray<ShownRow>
  readonly endGapFrom: number
  readonly endGapHeight: number
}

const tailStart = (rows: ReadonlyArray<TranscriptRowSpec>) => {
  const wanted = typeof window === "undefined" ? 0 : window.innerHeight
  let covered = 0
  return (
    rows.findLastIndex((row, index) => {
      if (covered >= wanted || rows.length - index > TAIL_ROWS_MOST) return true
      covered += rowHeightOf(row)
      return false
    }) + 1
  )
}

const layoutRows = (
  rows: ReadonlyArray<TranscriptRowSpec>,
  mounted: ReadonlySet<string>,
  tailFrom: number,
): RowLayout => {
  const shown: Array<ShownRow> = []
  let gapFrom = 0
  let gapHeight = 0
  rows.forEach((row, index) => {
    if (index < tailFrom && !mounted.has(row.rowId)) {
      gapHeight += rowHeightOf(row)
      return
    }
    shown.push({ index, gapFrom, gapHeight })
    gapFrom = index + 1
    gapHeight = 0
  })
  return { shown, endGapFrom: gapFrom, endGapHeight: gapHeight }
}

interface RowWindowView {
  readonly rows: ReadonlyArray<TranscriptRowSpec>
  readonly mounted: ReadonlySet<string>
  readonly tailFrom: number
  readonly layout: RowLayout
}

interface RowWindow {
  readonly scroller: HTMLElement
  readonly show: (view: RowWindowView) => void
  readonly reveal: (messageId: string) => boolean
  readonly find: (query: string, listener: (found: FoundCount) => void) => void
  readonly stepFound: (direction: "older" | "newer") => void
  readonly endFind: () => void
  readonly stop: () => void
}

const liveRowWindows = new Set<RowWindow>()

export const revealTranscriptRow = (messageId: string) =>
  Array.from(liveRowWindows).some((rowWindow) => rowWindow.reveal(messageId))

const rowWindowIn = (scroller: HTMLElement) =>
  Array.from(liveRowWindows).find(
    (rowWindow) => rowWindow.scroller === scroller,
  )

export const holdsWindowedTranscript = (scroller: HTMLElement) =>
  rowWindowIn(scroller) !== undefined

export const transcriptFindEngine = (scroller: HTMLElement): FindEngine => ({
  search: (query, listener) => rowWindowIn(scroller)?.find(query, listener),
  step: (direction) =>
    rowWindowIn(scroller)?.stepFound(direction === "up" ? "older" : "newer"),
  end: () => rowWindowIn(scroller)?.endFind(),
})

const makeRowWindow = (
  scroller: HTMLElement,
  container: HTMLElement,
  setMounted: (mounted: ReadonlySet<string>) => void,
): RowWindow => {
  let view: RowWindowView | undefined
  let known: ReadonlySet<string> = NO_ROWS_MOUNTED
  let frame: number | undefined
  let lastScrollTop = scroller.scrollTop
  let lastWorkAt = 0
  let pageLanded = false
  let finding:
    | {
        readonly pattern: RegExp
        readonly listener: (found: FoundCount) => void
      }
    | undefined
  let foundRows = NO_ROWS_FOUND
  let foundRow: string | undefined
  let settling: { readonly rowId: string; readonly frames: number } | undefined
  let seekFrame: number | undefined
  let painted: ReadonlyArray<Range> = []
  let unfoldedFor: string | undefined
  let unfolding = false
  const schedule = () => {
    frame ??= requestAnimationFrame(work)
  }
  const clearSeek = () => {
    seekFrame = undefined
    if (settling === undefined) delete scroller.dataset.outerSeeking
  }
  const stopSettling = () => {
    settling = undefined
    if (seekFrame !== undefined) cancelAnimationFrame(seekFrame)
    seekFrame = undefined
    delete scroller.dataset.outerSeeking
  }
  const seek = (delta: number) => {
    delete scroller.dataset.outerFollowing
    delete scroller.dataset.outerEasing
    scroller.dataset.outerSeeking = ""
    const before = scroller.scrollTop
    scroller.scrollTop += delta
    lastScrollTop = scroller.scrollTop
    if (seekFrame !== undefined) cancelAnimationFrame(seekFrame)
    seekFrame = requestAnimationFrame(clearSeek)
    return scroller.scrollTop !== before
  }
  const rowBox = (current: RowWindowView, index: number) => {
    const position = current.layout.shown.findIndex(
      (shown) => shown.index >= index,
    )
    const shown = current.layout.shown[position]
    const element =
      shown === undefined
        ? index >= current.layout.endGapFrom && current.layout.endGapHeight > 0
          ? container.lastElementChild
          : null
        : container.children[position]
    const row = current.rows[index]
    if (row === undefined || !(element instanceof HTMLElement)) return undefined
    const rect = element.getBoundingClientRect()
    if (shown?.index === index) {
      const top = rect.top + shown.gapHeight
      return { top, height: rect.bottom - top, element }
    }
    const gapFrom = shown?.gapFrom ?? current.layout.endGapFrom
    const top = current.rows
      .slice(gapFrom, index)
      .reduce((sum, earlier) => sum + rowHeightOf(earlier), rect.top)
    return { top, height: rowHeightOf(row), element: undefined }
  }
  const reportFound = () =>
    finding?.listener({
      count: foundRows.length,
      position:
        foundRow === undefined
          ? 0
          : foundRows.length - foundRows.indexOf(foundRow),
    })
  const searchRows = () => {
    const current = view
    const pattern = finding?.pattern
    foundRows =
      current === undefined || pattern === undefined
        ? NO_ROWS_FOUND
        : current.rows
            .filter((row) => row.searchText.search(pattern) !== -1)
            .map((row) => row.rowId)
    if (foundRow === undefined || !foundRows.includes(foundRow))
      foundRow = foundRows.at(-1)
  }
  const paintFound = () => {
    const every = highlightNamed(FOUND_HIGHLIGHT)
    const chosen = highlightNamed(FOUND_CURRENT_HIGHLIGHT)
    if (every === undefined || chosen === undefined) return
    for (const range of painted) {
      every.delete(range)
      chosen.delete(range)
    }
    painted = []
    const current = view
    const pattern = finding?.pattern
    if (current === undefined || pattern === undefined) return
    const wanted = new Set(foundRows)
    painted = current.layout.shown.flatMap((shown, position) => {
      const row = current.rows[shown.index]
      const element = container.children[position]
      if (
        row === undefined ||
        !(element instanceof HTMLElement) ||
        !wanted.has(row.rowId)
      )
        return []
      const ranges = foundRangesIn(element, pattern)
      const highlight = row.rowId === foundRow ? chosen : every
      for (const range of ranges) highlight.add(range)
      const found = `${row.rowId}\n${pattern.source}`
      if (
        row.rowId === foundRow &&
        ranges.length > 0 &&
        unfoldedFor !== found
      ) {
        unfoldedFor = found
        if (ranges.filter(unfoldAroundRange).length > 0) {
          unfolding = true
          settling = { rowId: row.rowId, frames: FOUND_SETTLE_FRAMES }
          schedule()
        }
      }
      return ranges
    })
  }
  const settleFound = () => {
    const current = view
    const wanted = settling
    if (current === undefined || wanted === undefined) return
    if (unfolding) {
      unfolding = false
      schedule()
      return
    }
    const box = rowBox(
      current,
      current.rows.findIndex((row) => row.rowId === wanted.rowId),
    )
    if (box === undefined || wanted.frames <= 0) {
      settling = undefined
      if (seekFrame === undefined) delete scroller.dataset.outerSeeking
      return
    }
    const bounds = scroller.getBoundingClientRect()
    const style = getComputedStyle(scroller)
    const viewTop =
      bounds.top + (Number.parseFloat(style.paddingTop) || 0) + FOUND_VIEW_INSET
    const viewBottom =
      bounds.bottom -
      (Number.parseFloat(style.paddingBottom) || 0) -
      FOUND_VIEW_INSET
    const mark =
      box.element === undefined
        ? undefined
        : painted.find((range) => box.element.contains(range.startContainer))
    const markBounds = mark?.getBoundingClientRect()
    const target =
      box.height <= viewBottom - viewTop || markBounds === undefined
        ? {
            top: box.top,
            bottom: Math.min(
              box.top + box.height,
              box.top + viewBottom - viewTop,
            ),
          }
        : markBounds
    const inView = target.top >= viewTop - 1 && target.bottom <= viewBottom + 1
    const moved = inView
      ? false
      : seek((target.top + target.bottom) / 2 - (viewTop + viewBottom) / 2)
    settling =
      box.element === undefined || (!inView && moved)
        ? { rowId: wanted.rowId, frames: wanted.frames - 1 }
        : undefined
    if (settling !== undefined) schedule()
    else if (seekFrame === undefined) delete scroller.dataset.outerSeeking
  }
  const bringFoundIntoView = () => {
    unfoldedFor = undefined
    settling =
      foundRow === undefined
        ? undefined
        : { rowId: foundRow, frames: FOUND_SETTLE_FRAMES }
    paintFound()
    settleFound()
  }
  const work = () => {
    frame = undefined
    const current = view
    if (current === undefined || !scroller.isConnected) return
    if (pageLanded) {
      pageLanded = false
      schedule()
      return
    }
    const started = performance.now()
    const bounds = scroller.getBoundingClientRect()
    const scrollTop = scroller.scrollTop
    const moved = scrollTop - lastScrollTop
    const elapsed = started - lastWorkAt
    const passing =
      settling === undefined &&
      elapsed <= SPEED_SAMPLE_GAP_MS &&
      Math.abs(moved) * 1000 >
        bounds.height * PASSING_VIEWPORTS_PER_SECOND * elapsed
    lastScrollTop = scrollTop
    lastWorkAt = started
    const next = new Set(current.mounted)
    let changed = false
    const entering: Array<{
      readonly rowId: string
      readonly weight: number
      readonly index: number
    }> = []
    const weightOf = (top: number, bottom: number) => {
      const above = bounds.top - bottom
      const below = top - bounds.bottom
      if (above > 0) return above * (moved > 0 ? ROWS_BEHIND_WEIGHT : 1)
      if (below > 0) return below * (moved < 0 ? ROWS_BEHIND_WEIGHT : 1)
      return 0
    }
    const scanGap = (from: number, to: number, top: number) => {
      let rowTop = top
      for (const [offset, row] of current.rows.slice(from, to).entries()) {
        if (rowTop - bounds.bottom > ROW_MOUNT_MARGIN) return
        const rowBottom = rowTop + rowHeightOf(row)
        if (bounds.top - rowBottom <= ROW_MOUNT_MARGIN)
          entering.push({
            rowId: row.rowId,
            weight: weightOf(rowTop, rowBottom),
            index: from + offset,
          })
        rowTop = rowBottom
      }
    }
    for (const rowId of next) {
      if (known.has(rowId)) continue
      next.delete(rowId)
      changed = true
    }
    current.layout.shown.forEach((shown, position) => {
      const element = container.children[position]
      const row = current.rows[shown.index]
      if (!(element instanceof HTMLElement) || row === undefined) return
      const rect = element.getBoundingClientRect()
      if (shown.gapHeight > 0) scanGap(shown.gapFrom, shown.index, rect.top)
      const top = rect.top + shown.gapHeight
      rememberRowHeight(row.rowId, rect.bottom - top)
      const near =
        Math.max(bounds.top - rect.bottom, top - bounds.bottom) <=
        ROW_KEEP_MARGIN
      if (near === next.has(row.rowId)) return
      if (near) next.add(row.rowId)
      else if (shown.index >= current.tailFrom || !rowInUse(element))
        next.delete(row.rowId)
      else return
      changed = true
    })
    const endGap = container.lastElementChild
    if (current.layout.endGapHeight > 0 && endGap !== null)
      scanGap(
        current.layout.endGapFrom,
        current.rows.length,
        endGap.getBoundingClientRect().top,
      )
    const commit = () => {
      const staged = new Set(next)
      flushSync(() => setMounted(staged))
    }
    let remainingInView = false
    if (passing || entering.length === 0) {
      if (changed) commit()
    } else {
      const targetRowId = settling?.rowId
      entering.sort(
        (first, second) =>
          (first.rowId === targetRowId ? -1 : 0) -
            (second.rowId === targetRowId ? -1 : 0) ||
          first.weight - second.weight ||
          second.index - first.index,
      )
      const allowed =
        entering[0]?.weight === 0 ? ROW_WORK_IN_VIEW_MS : ROW_WORK_AHEAD_MS
      const mountStarted = performance.now()
      let mountedCount = 0
      for (const { rowId } of entering) {
        next.add(rowId)
        commit()
        mountedCount += 1
        if (performance.now() - mountStarted >= allowed) break
      }
      remainingInView = entering
        .slice(mountedCount)
        .some((row) => row.weight === 0)
    }
    if (!passing && !remainingInView && settling !== undefined) settleFound()
    if (changed || passing || entering.length > 0) schedule()
  }
  const resized = new ResizeObserver(schedule)
  resized.observe(scroller)
  resized.observe(container)
  scroller.addEventListener("scroll", schedule, { passive: true })
  scroller.addEventListener("wheel", stopSettling, { passive: true })
  scroller.addEventListener("touchmove", stopSettling, { passive: true })
  scroller.addEventListener("pointerdown", stopSettling, { passive: true })
  const rowWindow: RowWindow = {
    scroller,
    show: (shown) => {
      const rowsChanged = view?.rows !== shown.rows
      if (rowsChanged) known = new Set(shown.rows.map((row) => row.rowId))
      if (view !== undefined && shown.rows.length > view.rows.length)
        pageLanded = true
      view = shown
      if (rowsChanged) schedule()
      if (finding === undefined) return
      if (rowsChanged) {
        searchRows()
        reportFound()
      }
      paintFound()
    },
    reveal: (messageId) => {
      const current = view
      if (current === undefined) return false
      const box = rowBox(
        current,
        current.rows.findIndex((row) => rowHoldsMessage(row, messageId)),
      )
      if (box === undefined || box.element !== undefined) return false
      const bounds = scroller.getBoundingClientRect()
      seek(box.top + box.height / 2 - (bounds.top + bounds.height / 2))
      schedule()
      return true
    },
    find: (query, listener) => {
      const pattern = findPatternOf(query, "markdown")
      finding = pattern === undefined ? undefined : { pattern, listener }
      searchRows()
      if (finding === undefined) listener({ count: 0, position: 0 })
      else reportFound()
      bringFoundIntoView()
    },
    stepFound: (direction) => {
      const at = foundRow === undefined ? -1 : foundRows.indexOf(foundRow)
      if (at === -1) return
      foundRow =
        foundRows[
          (at + (direction === "older" ? -1 : 1) + foundRows.length) %
            foundRows.length
        ]
      reportFound()
      bringFoundIntoView()
    },
    endFind: () => {
      finding = undefined
      foundRows = NO_ROWS_FOUND
      foundRow = undefined
      stopSettling()
      paintFound()
    },
    stop: () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      if (seekFrame !== undefined) cancelAnimationFrame(seekFrame)
      seekFrame = undefined
      settling = undefined
      delete scroller.dataset.outerSeeking
      finding = undefined
      paintFound()
      view = undefined
      resized.disconnect()
      scroller.removeEventListener("scroll", schedule)
      scroller.removeEventListener("wheel", stopSettling)
      scroller.removeEventListener("touchmove", stopSettling)
      scroller.removeEventListener("pointerdown", stopSettling)
      liveRowWindows.delete(rowWindow)
    },
  }
  liveRowWindows.add(rowWindow)
  return rowWindow
}

const rowWindows = new WeakMap<
  HTMLElement,
  { readonly scroller: HTMLElement; readonly rowWindow: RowWindow }
>()

const rowWindowOf = (
  scroller: HTMLElement,
  container: HTMLElement,
  setMounted: (mounted: ReadonlySet<string>) => void,
) => {
  const held = rowWindows.get(container)
  if (held?.scroller === scroller) return held.rowWindow
  held?.rowWindow.stop()
  const rowWindow = makeRowWindow(scroller, container, setMounted)
  rowWindows.set(container, { scroller, rowWindow })
  return rowWindow
}

const stopRowWindowWith = (container: HTMLDivElement | null) => {
  if (container === null) return undefined
  return () => {
    rowWindows.get(container)?.rowWindow.stop()
    rowWindows.delete(container)
  }
}

const sameRowInputs = (previous: DependencyList, next: DependencyList) =>
  previous.length === next.length &&
  previous.every((value, index) => Object.is(value, next[index]))

const TranscriptRow = memo(
  function TranscriptRow({
    messageIds,
    gapAbove,
    render,
  }: {
    readonly messageIds: string
    readonly gapAbove: number
    readonly inputs: DependencyList
    readonly render: () => ReactNode
  }) {
    return (
      <div
        {...stylex.props(s0.row, gapAbove > 0 && s0.rowGapAbove(gapAbove))}
        data-outer-transcript-row={messageIds}
      >
        {render()}
      </div>
    )
  },
  (previous, next) =>
    previous.messageIds === next.messageIds &&
    previous.gapAbove === next.gapAbove &&
    sameRowInputs(previous.inputs, next.inputs),
)

export function WindowedTranscript({
  label,
  rows,
}: {
  readonly label: string
  readonly rows: ReadonlyArray<TranscriptRowSpec>
}) {
  const scroller = use(ConversationScrollerContext)
  const [mounted, setMounted] = useState(NO_ROWS_MOUNTED)
  const tailFrom = tailStart(rows)
  const layout = layoutRows(rows, mounted, tailFrom)
  const showRows = useCallback(
    (marker: HTMLSpanElement | null) => {
      const container = marker?.previousElementSibling
      if (scroller === null || !(container instanceof HTMLElement)) return
      rowWindowOf(scroller, container, setMounted).show({
        rows,
        mounted,
        tailFrom,
        layout,
      })
    },
    [scroller, rows, mounted, tailFrom, layout],
  )
  return (
    <>
      <div
        ref={stopRowWindowWith}
        {...stylex.props(s0.windowed)}
        role="log"
        aria-label={label}
        aria-live="polite"
        aria-relevant="additions"
      >
        {layout.shown.map(({ index, gapHeight }) => {
          const row = rows[index]
          if (row === undefined) return null
          return (
            <TranscriptRow
              key={row.rowId}
              messageIds={row.messageIds}
              gapAbove={gapHeight}
              inputs={row.inputs}
              render={row.render}
            />
          )
        })}
        {layout.endGapHeight > 0 ? (
          <div {...stylex.props(s0.rowHeight(layout.endGapHeight))} />
        ) : null}
      </div>
      <span ref={showRows} hidden />
    </>
  )
}
