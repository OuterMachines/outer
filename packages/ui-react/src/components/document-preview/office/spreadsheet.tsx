// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import {
  cellAtPoint,
  extendTo,
  hyperlinkAtCell,
  normalizeRange,
  parseHyperlinkLocation,
  rangeRect,
  safeExternalHyperlink,
  selectionAt,
  selectionKeyReducer,
  type CellAddr,
  type CellRange,
  type Selection,
} from "@betteroffice/xlsx/headless"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState, type RefObject } from "react"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import { externalUrl } from "#internal/office-preview/links"
import {
  commentExcerpt,
  commentTargetId,
  type OfficeCommentPicking,
} from "#internal/office-preview/office-comment"
import type { WorkbookView } from "#internal/office-preview/office-protocol"
import {
  columnName,
  contains,
  coverMerges,
  lastCell,
  selectCell,
  settleMerges,
  skipHidden,
} from "#internal/office-preview/sheet-cells"
import {
  headerHeight,
  paintCells,
  paintHeaders,
  paintSelection,
  shiftGrid,
  type Painted,
} from "#internal/office-preview/sheet-paint"
import type {
  SheetFrameRequest,
  SheetLayout,
  SheetMethods,
  SheetTab,
} from "#internal/office-preview/sheet-protocol"
import {
  bufferedViewport,
  cachedViewport,
  retainCachedViewport,
} from "#internal/office-preview/sheet-viewport"
import {
  createWorkerClient,
  SupersededError,
  type WorkerClient,
} from "#internal/office-preview/worker-rpc"

type Client = WorkerClient<SheetMethods>

const COMMENT_SAMPLE_SIDE = 4
const COMMENT_SAMPLE_VALUES = 4

const sheetReference = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_.]*$/u.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`

const cellAddress = (row: number, col: number) =>
  `${columnName(col)}${String(row + 1)}`

const rangeAddress = (range: CellRange) =>
  range.top === range.bottom && range.left === range.right
    ? cellAddress(range.top, range.left)
    : `${cellAddress(range.top, range.left)}:${cellAddress(range.bottom, range.right)}`

const valuesSuffix = (values: ReadonlyArray<string>, single: boolean) => {
  const shown = values.slice(0, COMMENT_SAMPLE_VALUES).map(commentExcerpt)
  if (shown.length === 0) return ""
  if (single) return ` ${shown.join(" ")}`
  const more = values.length > COMMENT_SAMPLE_VALUES ? ", …" : ""
  return ` (${shown.join(", ")}${more})`
}

type Opened = {
  readonly engine: Client
  readonly tabs: ReadonlyArray<SheetTab>
  readonly layout: SheetLayout
  readonly target?: CellAddr | undefined
  readonly selection?: Selection | undefined
}

export default function SpreadsheetPreview({
  bytes,
  view,
  picking: commentPicking,
  onDetails,
  onError,
}: {
  readonly bytes: ArrayBuffer
  readonly view: WorkbookView
  readonly picking?: OfficeCommentPicking | undefined
  readonly onDetails: (text: string) => void
  readonly onError: (cause: Error) => void
}) {
  const [preview, setPreview] = useState<{
    readonly opened: Opened
    readonly error?: string | undefined
  }>()
  const picking = useRef<AbortController | null>(null)
  const sheetView = useRef<HTMLDivElement | null>(null)
  const selectedRef = useRef<
    { readonly sheet: number; readonly selection: Selection } | undefined
  >(undefined)
  const [restart, setRestart] = useState<{
    readonly source: ArrayBuffer
    readonly sheet: number
    readonly target?: CellAddr | undefined
    readonly error?: string | undefined
  }>()
  const resume = restart?.source === bytes ? restart : undefined

  const attachWorker = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      setPreview(undefined)
      const controller = new AbortController()
      const worker = new Worker(
        new URL("./spreadsheet.worker.ts", import.meta.url),
        { type: "module" },
      )
      const engine = createWorkerClient<SheetMethods>(worker)
      const fail = (cause: Error | Event) => {
        if (controller.signal.aborted) return
        onError(
          cause instanceof Error
            ? cause
            : new Error("Could not render this workbook."),
        )
      }
      worker.addEventListener("error", fail)
      worker.addEventListener("messageerror", fail)

      const copy = bytes.slice(0)
      void engine
        .call(
          "open",
          { bytes: copy, view },
          { transfer: [copy], signal: controller.signal },
        )
        .then(async (value) => {
          if (!value) {
            throw new Error("This workbook has no visible sheets.")
          }
          let opened: Opened = { ...value, engine }
          let error = resume?.error
          if (resume?.sheet === value.layout.info.activeSheet) {
            opened = { ...opened, target: resume.target }
          } else if (resume) {
            const layout = await engine
              .call(
                "show",
                { sheet: resume.sheet },
                { signal: controller.signal },
              )
              .catch(() => undefined)
            if (controller.signal.aborted) return
            if (layout) {
              opened = { ...opened, layout, target: resume.target }
            } else {
              error = "This sheet could not be opened."
              if (engine.failed()) {
                setRestart({
                  source: bytes,
                  sheet: value.layout.info.activeSheet,
                  error,
                })
                return
              }
            }
          }
          if (controller.signal.aborted) return
          const root = sheetView.current
          const sheet = opened.layout.info.activeSheet
          if (
            resume &&
            !opened.target &&
            root?.dataset.sheet === String(sheet)
          ) {
            opened = {
              ...opened,
              selection:
                selectedRef.current?.sheet === sheet
                  ? selectedRef.current.selection
                  : undefined,
              layout: {
                ...opened.layout,
                info: {
                  ...opened.layout.info,
                  initialScrollX: root.scrollLeft,
                  initialScrollY: root.scrollTop,
                },
              },
            }
          }
          setPreview({ opened, error })
          onDetails(
            value.tabs.length === 1
              ? "1 sheet"
              : `${String(value.tabs.length)} sheets`,
          )
        })
        .catch((cause) =>
          fail(cause instanceof Error ? cause : new Error(String(cause))),
        )

      return () => {
        controller.abort()
        picking.current?.abort()
        engine.close()
      }
    },
    [bytes, onDetails, onError, resume, view],
  )

  const show = useCallback(
    (sheet: number, target?: CellAddr) => {
      if (!preview) return
      const { opened } = preview
      picking.current?.abort()
      setPreview(preview)
      if (opened.engine.failed()) {
        setRestart({ source: bytes, sheet, target })
        return
      }
      if (sheet === opened.layout.info.activeSheet) return
      const controller = new AbortController()
      picking.current = controller
      void opened.engine
        .call("show", { sheet }, { signal: controller.signal })
        .then((layout) => {
          if (!controller.signal.aborted) {
            setPreview({
              opened: { ...opened, layout, target, selection: undefined },
            })
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return
          const error = "This sheet could not be opened."
          setPreview({ opened, error })
          if (opened.engine.failed()) {
            setRestart({
              source: bytes,
              sheet: opened.layout.info.activeSheet,
              error,
            })
          }
        })
    },
    [bytes, preview],
  )

  const navigateSheet = useCallback(
    (name: string, cell: CellAddr) => {
      if (!preview) return
      const tab = preview.opened.tabs.find(
        (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
      )
      if (tab) show(tab.index, cell)
    },
    [preview, show],
  )

  return (
    <div ref={attachWorker} {...stylex.props(s.root)}>
      {!preview ? (
        <div {...stylex.props(s.centered)}>
          <p {...stylex.props(s.statusText)} role="status">
            Loading workbook…
          </p>
        </div>
      ) : (
        <>
          {preview.error ? (
            <div role="status" {...stylex.props(s.banner)}>
              {preview.error}
            </div>
          ) : null}
          <SpreadsheetGrid
            key={preview.opened.layout.info.activeSheet}
            scroller={sheetView}
            engine={preview.opened.engine}
            layout={preview.opened.layout}
            initialCell={preview.opened.target}
            initialSelection={preview.opened.selection}
            selectedRef={selectedRef}
            picking={commentPicking}
            onNavigate={navigateSheet}
          />
          <div
            role="tablist"
            aria-label="Sheets"
            {...stylex.props(s.sheetTabs)}
            onKeyDown={(event) => {
              if (
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.nativeEvent.isComposing
              ) {
                return
              }
              const buttons =
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                )
              const current = Array.from(buttons).findIndex(
                (button) => button === event.target,
              )
              const count = preview.opened.tabs.length
              const next =
                event.key === "ArrowRight"
                  ? (current + 1) % count
                  : event.key === "ArrowLeft"
                    ? (current + count - 1) % count
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? count - 1
                        : -1
              if (next < 0) return
              event.preventDefault()
              const tab = preview.opened.tabs[next]
              if (tab) show(tab.index)
              buttons[next]?.focus()
            }}
          >
            {preview.opened.tabs.map((tab) => {
              const selected =
                tab.index === preview.opened.layout.info.activeSheet
              return (
                <button
                  key={tab.index}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => show(tab.index)}
                  {...stylex.props(s.sheetTab, selected && s.sheetTabActive)}
                >
                  {tab.name}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

function SpreadsheetGrid({
  scroller,
  engine,
  layout,
  initialCell,
  initialSelection,
  selectedRef,
  picking,
  onNavigate,
}: {
  readonly scroller: RefObject<HTMLDivElement | null>
  readonly engine: Client
  readonly layout: SheetLayout
  readonly initialCell: CellAddr | undefined
  readonly initialSelection: Selection | undefined
  readonly selectedRef: RefObject<
    { readonly sheet: number; readonly selection: Selection } | undefined
  >
  readonly picking: OfficeCommentPicking | undefined
  readonly onNavigate: (sheet: string, cell: CellAddr) => void
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const spacer = useRef<HTMLDivElement | null>(null)
  const columnHeaderBand = useRef<HTMLDivElement | null>(null)
  const rowHeaderBand = useRef<HTMLDivElement | null>(null)
  const navigateRef = useRef(onNavigate)
  navigateRef.current = onNavigate
  const pickingRef = useRef(picking)
  pickingRef.current = picking

  const [notice, setNotice] = useState("")
  const [reader, setReader] = useState<
    ReadonlyArray<{
      readonly row: number
      readonly col: number
      readonly text: string
    }>
  >([])
  const [active, setActive] = useState({ row: 0, col: 0 })

  const attachGrid = useCallback(
    (root: HTMLDivElement | null) => {
      scroller.current = root
      const target = canvas.current
      const space = spacer.current
      const columns = columnHeaderBand.current
      const rows = rowHeaderBand.current
      if (!root || !target || !space || !columns || !rows) return undefined
      const context = target.getContext("2d")
      if (!context) return undefined

      const controller = new AbortController()
      let info = layout.info
      let chartWidth = layout.chartWidth
      let chartHeight = layout.chartHeight
      const sheet = info.activeSheet
      const frozen = { rows: info.frozenRows, cols: info.frozenCols }
      const headers = { width: 44, height: headerHeight }
      let selection: Selection =
        initialSelection ?? selectionAt(initialCell ?? { row: 0, col: 0 })
      let painted: Painted | undefined
      let grid: ReturnType<typeof shiftGrid> | undefined
      let raf = 0
      let requested = ""
      let sent = 0
      let received = 0
      let drag = false
      let resizing:
        | {
            readonly axis: "row" | "column"
            readonly pointerId: number
            readonly index: number
            readonly start: number
            readonly edge: number
            delta: number
          }
        | undefined
      let resizingPending = false
      let header: "row" | "column" | "all" | undefined
      let pressed: { readonly row: number; readonly col: number } | undefined
      let end: { readonly x: number; readonly y: number } | undefined
      let left = info.initialScrollX
      let top = info.initialScrollY
      let drawn = { x: left, y: top }
      let reachX = 0
      let reachY = 0
      let readController: AbortController | undefined
      let revealController: AbortController | undefined

      const range = () => coverMerges(normalizeRange(selection), layout.merges)
      const at = (cell: { readonly row: number; readonly col: number }) =>
        selectCell(cell, layout.merges, layout.hidden)

      const commentOnSelection = (commenting: OfficeCommentPicking) => {
        const selected = range()
        const single =
          selected.top === selected.bottom && selected.left === selected.right
        const reference = `${sheetReference(info.sheetNames[sheet] ?? "")}!${rangeAddress(selected)}`
        const sample = {
          top: selected.top,
          left: selected.left,
          bottom: Math.min(
            selected.bottom,
            selected.top + COMMENT_SAMPLE_SIDE - 1,
          ),
          right: Math.min(
            selected.right,
            selected.left + COMMENT_SAMPLE_SIDE - 1,
          ),
        }
        const locate = () => {
          if (!grid) return undefined
          const rect = rangeRect(grid, selected)
          if (!rect) return undefined
          const box = target.getBoundingClientRect()
          const originX = box.left + headers.width
          const originY = box.top + headers.height
          const left = Math.max(originX, originX + rect.x)
          const top = Math.max(originY, originY + rect.y)
          const right = Math.min(box.right, originX + rect.x + rect.w)
          const bottom = Math.min(box.bottom, originY + rect.y + rect.h)
          return right > left && bottom > top
            ? new DOMRect(left, top, right - left, bottom - top)
            : undefined
        }
        void engine
          .call(
            "cells",
            { sheet, range: sample },
            { signal: controller.signal },
          )
          .then(
            (rows) =>
              rows
                .flat()
                .map((text) => text.trim())
                .filter((text) => text.length > 0),
            (): ReadonlyArray<string> => [],
          )
          .then((values) => {
            if (controller.signal.aborted) return
            commenting.onPick({
              id: commentTargetId(),
              label: `${reference}${valuesSuffix(values, single)}`,
              locate,
            })
          })
      }

      const schedule = () => {
        if (raf || controller.signal.aborted) return
        raf = requestAnimationFrame(() => {
          raf = 0
          paint()
        })
      }

      const resizeArea = () => {
        const width = Math.min(
          (end?.x ?? Infinity) + (painted?.frame.frozen.width ?? 0),
          Math.max(
            info.contentWidth,
            chartWidth,
            reachX,
            left + root.clientWidth,
          ) + root.clientWidth,
        )
        const height = Math.min(
          (end?.y ?? Infinity) + (painted?.frame.frozen.height ?? 0),
          Math.max(
            info.contentHeight,
            chartHeight,
            reachY,
            top + root.clientHeight,
          ) + root.clientHeight,
        )
        space.style.width = `${String(headers.width + width)}px`
        space.style.height = `${String(headers.height + height)}px`
      }

      const paint = () => {
        const ratio = window.devicePixelRatio || 1
        const width = root.clientWidth
        const height = root.clientHeight
        const size = {
          width: width - headers.width,
          height: height - headers.height,
        }
        if (size.width <= 0 || size.height <= 0) return
        columns.style.width = `${String(size.width)}px`
        rows.style.height = `${String(size.height)}px`
        left = root.scrollLeft
        top = root.scrollTop
        resizeArea()
        const viewport = { x: left, y: top, ...size }
        drawn = painted
          ? cachedViewport(painted.frame.viewport, viewport)
          : viewport
        const input: SheetFrameRequest = {
          sheet,
          x: left,
          y: top,
          ...size,
          ratio,
          offset: { x: 0, y: 0 },
          wider: bufferedViewport(viewport),
        }
        const key = JSON.stringify(input)
        const needsFrame =
          !painted ||
          requested === "" ||
          drawn.x !== left ||
          drawn.y !== top ||
          painted.request.width !== size.width ||
          painted.request.height !== size.height ||
          painted.request.ratio !== ratio
        if (needsFrame && key !== requested) {
          requested = key
          sent += 1
          const order = sent
          void engine
            .call("frame", input, { key: "frame", signal: controller.signal })
            .then((reply) => {
              if (order < received || controller.signal.aborted) {
                reply?.bitmap.close()
                return
              }
              received = order
              if (!reply) {
                if (requested === key) requested = ""
                setNotice(
                  "These cells could not be drawn. Try scrolling to another area.",
                )
                return
              }
              if (
                painted &&
                retainCachedViewport(painted.frame.viewport, reply.viewport, {
                  x: root.scrollLeft,
                  y: root.scrollTop,
                  width: root.clientWidth - headers.width,
                  height: root.clientHeight - headers.height,
                })
              ) {
                reply.bitmap.close()
                if (requested === key) {
                  requested = JSON.stringify(painted.request)
                }
                return
              }
              setNotice("")
              painted?.frame.bitmap.close()
              painted = { request: input, frame: reply }
              end = reply.end
              schedule()
            })
            .catch((cause) => {
              if (
                !(cause instanceof SupersededError) &&
                !controller.signal.aborted
              ) {
                if (requested === key) requested = ""
                setNotice("These cells could not be drawn.")
              }
            })
        }

        if (
          target.width !== Math.round(width * ratio) ||
          target.height !== Math.round(height * ratio)
        ) {
          target.width = Math.round(width * ratio)
          target.height = Math.round(height * ratio)
          target.style.width = `${String(width)}px`
          target.style.height = `${String(height)}px`
        }

        if (!painted) {
          context.fillStyle = "#ffffff"
          context.fillRect(0, 0, target.width, target.height)
          return
        }

        paintCells(context, painted, { ratio, headers, ...drawn, ...size })
        grid =
          painted.frame.grid &&
          shiftGrid(painted.frame.grid, frozen, painted.frame.frozen, {
            x: painted.frame.viewport.x - drawn.x,
            y: painted.frame.viewport.y - drawn.y,
          })
        if (!grid) return
        const anchor = selection.anchor
        paintSelection(context, {
          grid,
          ratio,
          headers,
          ...size,
          range: range(),
          active: coverMerges(
            {
              top: anchor.row,
              left: anchor.col,
              bottom: anchor.row,
              right: anchor.col,
            },
            layout.merges,
          ),
        })
        paintHeaders(context, {
          grid,
          ratio,
          headers,
          width,
          height,
          selected: range(),
        })

        if (resizing) {
          const edge = resizing.edge + resizing.delta
          context.save()
          context.setTransform(ratio, 0, 0, ratio, 0, 0)
          context.strokeStyle = "#217346"
          context.lineWidth = 1
          context.setLineDash([4, 3])
          context.beginPath()
          if (resizing.axis === "column") {
            context.moveTo(edge + headers.width, 0)
            context.lineTo(edge + headers.width, height)
          } else {
            context.moveTo(0, edge + headers.height)
            context.lineTo(width, edge + headers.height)
          }
          context.stroke()
          context.restore()
        }
      }

      const read = () => {
        selectedRef.current = { sheet, selection }
        const focus = selection.focus
        setActive(focus)
        readController?.abort()
        readController = new AbortController()
        const topRow = Math.max(0, focus.row - 5)
        const leftCol = Math.max(0, focus.col - 3)
        const cellRange = {
          top: topRow,
          left: leftCol,
          bottom: Math.min(lastCell.row, topRow + 10),
          right: Math.min(lastCell.col, leftCol + 6),
        }
        void engine
          .call(
            "cells",
            { sheet, range: cellRange },
            { key: "reader", signal: readController.signal },
          )
          .then((sheetRows) => {
            if (!controller.signal.aborted) {
              setReader(
                sheetRows.flatMap((row, r) =>
                  row.map((text, c) => ({
                    row: topRow + r,
                    col: leftCol + c,
                    text,
                  })),
                ),
              )
            }
          })
          .catch(() => undefined)
      }

      const select = (next: Selection) => {
        revealController?.abort()
        selection = next
        read()
        schedule()
      }

      const reveal = () => {
        const cell = selection.focus
        const revealing = new AbortController()
        revealController = revealing
        void engine
          .call(
            "position",
            { sheet, cell },
            { key: "position", signal: revealing.signal },
          )
          .then((position) => {
            if (!position || revealing.signal.aborted) return
            const panes = painted?.frame.frozen ?? { width: 0, height: 0 }
            const place = (
              start: number,
              next: number,
              current: number,
              visible: number,
            ) =>
              start < current
                ? start
                : next > current + visible
                  ? next - visible
                  : current
            const x =
              cell.col < info.frozenCols
                ? left
                : place(
                    position.start.x,
                    position.next.x,
                    left,
                    root.clientWidth - headers.width - panes.width,
                  )
            const y =
              cell.row < info.frozenRows
                ? top
                : place(
                    position.start.y,
                    position.next.y,
                    top,
                    root.clientHeight - headers.height - panes.height,
                  )
            reachX = Math.max(reachX, x + root.clientWidth)
            reachY = Math.max(reachY, y + root.clientHeight)
            resizeArea()
            root.scrollTo({ left: Math.max(0, x), top: Math.max(0, y) })
            schedule()
          })
          .catch(() => undefined)
      }

      const hit = (event: PointerEvent) => {
        if (!grid) return undefined
        const rect = target.getBoundingClientRect()
        const x = event.clientX - rect.left - headers.width
        const y = event.clientY - rect.top - headers.height
        const frame = painted?.frame
        if (
          frame &&
          ((x >= frame.frozen.width &&
            x < frame.frozen.width + frame.viewport.x - drawn.x) ||
            (y >= frame.frozen.height &&
              y < frame.frozen.height + frame.viewport.y - drawn.y))
        ) {
          return undefined
        }
        const cell = cellAtPoint(
          grid,
          Math.max(0, Math.min(x, root.clientWidth - headers.width - 1)),
          Math.max(0, Math.min(y, root.clientHeight - headers.height - 1)),
        )
        return cell ? { cell, x, y } : undefined
      }

      const resizeHit = (event: PointerEvent) => {
        if (!grid || resizingPending) return undefined
        const rect = target.getBoundingClientRect()
        const x = event.clientX - rect.left - headers.width
        const y = event.clientY - rect.top - headers.height
        const axis: "row" | "column" | undefined =
          x >= 0 && y < 0 ? "column" : y >= 0 && x < 0 ? "row" : undefined
        if (!axis) return undefined
        const offsets = axis === "column" ? grid.colOffsets : grid.rowOffsets
        const indices = axis === "column" ? grid.colIndices : grid.rowIndices
        const start = axis === "column" ? grid.startCol : grid.startRow
        const point = axis === "column" ? x : y
        for (let i = 1; i < offsets.length; i++) {
          const edge = offsets[i] ?? 0
          const previous = offsets[i - 1] ?? 0
          const size = edge - previous
          if (edge > 0 && size > 0 && Math.abs(point - edge) <= 4) {
            return {
              axis,
              pointerId: event.pointerId,
              index: indices?.[i - 1] ?? start + i - 1,
              start: axis === "column" ? event.clientX : event.clientY,
              delta: 0,
              edge,
            }
          }
        }
        return undefined
      }

      const pointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || resizingPending || resizing) return
        const track = resizeHit(event)
        if (track) {
          event.preventDefault()
          root.focus({ preventScroll: true })
          root.setPointerCapture(event.pointerId)
          resizing = track
          pressed = undefined
          schedule()
          return
        }
        const found = hit(event)
        if (!found) return
        root.focus({ preventScroll: true })
        root.setPointerCapture(event.pointerId)
        drag = true
        header =
          found.x < 0
            ? found.y < 0
              ? "all"
              : "row"
            : found.y < 0
              ? "column"
              : undefined
        pressed = header || event.shiftKey ? undefined : found.cell
        if (found.x < 0 && found.y < 0) {
          select({
            anchor: { row: lastCell.row, col: lastCell.col },
            focus: { row: 0, col: 0 },
          })
        } else if (found.x < 0) {
          select({
            anchor: { row: found.cell.row, col: lastCell.col },
            focus: { row: found.cell.row, col: 0 },
          })
        } else if (found.y < 0) {
          select({
            anchor: { row: lastCell.row, col: found.cell.col },
            focus: { row: 0, col: found.cell.col },
          })
        } else {
          select(
            event.shiftKey ? extendTo(selection, found.cell) : at(found.cell),
          )
        }
      }

      const pointerMove = (event: PointerEvent) => {
        if (resizing) {
          if (event.pointerId !== resizing.pointerId) return
          const point =
            resizing.axis === "column" ? event.clientX : event.clientY
          resizing.delta = Math.round(point - resizing.start)
          schedule()
          return
        }
        const hovered = resizeHit(event)
        root.style.cursor = hovered
          ? hovered.axis === "column"
            ? "col-resize"
            : "row-resize"
          : ""
        if (!drag) return
        const found = hit(event)
        if (found && header !== "all") {
          select(
            extendTo(selection, {
              row: header === "column" ? 0 : found.cell.row,
              col: header === "row" ? 0 : found.cell.col,
            }),
          )
        }
      }

      const pointerUp = (event: PointerEvent) => {
        if (resizing) {
          if (event.pointerId !== resizing.pointerId) return
          const track = resizing
          resizing = undefined
          root.style.cursor = ""
          root.releasePointerCapture(event.pointerId)
          schedule()
          if (track.delta === 0) return
          resizingPending = true
          setNotice("Resizing preview…")
          void engine
            .call(
              "resize",
              {
                sheet,
                axis: track.axis,
                index: track.index,
                delta: track.delta,
              },
              { signal: controller.signal },
            )
            .then((nextLayout) => {
              if (controller.signal.aborted) return
              info = nextLayout.info
              chartWidth = nextLayout.chartWidth
              chartHeight = nextLayout.chartHeight
              painted?.frame.bitmap.close()
              painted = undefined
              grid = undefined
              sent += 1
              received = sent
              requested = ""
              end = undefined
              schedule()
            })
            .catch(() => {
              if (!controller.signal.aborted) {
                setNotice("This row or column could not be resized.")
              }
            })
            .finally(() => {
              resizingPending = false
            })
          return
        }

        const dragged = drag
        drag = false
        const commenting = pickingRef.current
        if (commenting && dragged) {
          commentOnSelection(commenting)
          return
        }
        const found = hit(event)
        if (
          !found ||
          !pressed ||
          found.cell.row !== pressed.row ||
          found.cell.col !== pressed.col
        ) {
          return
        }
        const merge = layout.merges.find((item) => contains(item, found.cell))
        const cell = merge ? { row: merge.top, col: merge.left } : found.cell
        const list = painted?.frame
        if (!list) return
        const link = hyperlinkAtCell(
          {
            width: 0,
            height: 0,
            commands: [],
            hyperlinks: [...list.hyperlinks],
          },
          cell.row,
          cell.col,
        )
        if (!link) return
        const url = safeExternalHyperlink(link)
        const safe = url && externalUrl(url)
        if (safe) {
          window.open(safe, "_blank", "noopener,noreferrer")
          return
        }
        const internal =
          link.location &&
          parseHyperlinkLocation(link.location, info.sheetNames[sheet] ?? "")
        if (!internal) return
        if (
          internal.sheetName.toLowerCase() !==
          (info.sheetNames[sheet] ?? "").toLowerCase()
        ) {
          navigateRef.current(internal.sheetName, {
            row: internal.row,
            col: internal.col,
          })
        } else {
          select(at({ row: internal.row, col: internal.col }))
          reveal()
        }
      }

      const copy = () => {
        const used = layout.used
        const selected = range()
        const clipped = {
          ...selected,
          bottom: Math.min(
            selected.bottom,
            Math.max(selected.top, used?.bottom ?? 0),
          ),
          right: Math.min(
            selected.right,
            Math.max(selected.left, used?.right ?? 0),
          ),
        }
        if (
          (clipped.bottom - clipped.top + 1) *
            (clipped.right - clipped.left + 1) >
          200_000
        ) {
          setNotice("Select fewer than 200,000 cells to copy.")
          return
        }
        void engine
          .call(
            "copy",
            { sheet, range: clipped },
            { signal: controller.signal },
          )
          .then((text) => {
            if (text === undefined) throw new Error("No cells")
            return navigator.clipboard.writeText(text)
          })
          .catch(() => {
            if (!controller.signal.aborted) {
              setNotice("The selected cells could not be copied.")
            }
          })
      }

      const key = (event: KeyboardEvent) => {
        if (event.key === "Escape" && (resizing || event.repeat)) {
          event.preventDefault()
          event.stopPropagation()
          if (!resizing) return
          root.releasePointerCapture(resizing.pointerId)
          resizing = undefined
          root.style.cursor = ""
          schedule()
          return
        }
        if (event.key === "Tab" || event.altKey || event.isComposing) return
        const command = event.ctrlKey || event.metaKey
        if (command && !event.shiftKey && event.key.toLowerCase() === "c") {
          event.preventDefault()
          copy()
          return
        }
        const action = selectionKeyReducer(selection, event, {
          rows: Math.max(
            (layout.used?.bottom ?? 0) + 1,
            selection.focus.row + 1,
          ),
          cols: Math.max(
            (layout.used?.right ?? 0) + 1,
            selection.focus.col + 1,
          ),
          rowsPerPage: Math.max(
            1,
            Math.floor((root.clientHeight - headerHeight) / 20),
          ),
        })
        if (action.type !== "move") return
        event.preventDefault()
        select(
          skipHidden(
            selection.focus,
            settleMerges(
              selection,
              action.selection,
              layout.merges,
              layout.hidden,
              !command,
            ),
            layout.hidden,
            layout.merges,
          ),
        )
        reveal()
      }

      const cancel = (event: PointerEvent) => {
        if (resizing && event.pointerId !== resizing.pointerId) return
        drag = false
        pressed = undefined
        resizing = undefined
        root.style.cursor = ""
        schedule()
      }

      const leave = () => {
        if (!drag && !resizing) root.style.cursor = ""
      }

      root.addEventListener("scroll", schedule)
      root.addEventListener("keydown", key)
      root.addEventListener("pointerdown", pointerDown)
      root.addEventListener("pointermove", pointerMove)
      root.addEventListener("pointerup", pointerUp)
      root.addEventListener("pointercancel", cancel)
      root.addEventListener("lostpointercapture", cancel)
      root.addEventListener("pointerleave", leave)
      const observer = new ResizeObserver(schedule)
      observer.observe(root)
      window.addEventListener("resize", schedule)

      resizeArea()
      root.scrollTo({ left, top })
      if (initialCell) {
        selection = at(initialCell)
        reveal()
      }
      read()
      schedule()

      return () => {
        controller.abort()
        readController?.abort()
        revealController?.abort()
        cancelAnimationFrame(raf)
        observer.disconnect()
        window.removeEventListener("resize", schedule)
        painted?.frame.bitmap.close()
        root.removeEventListener("scroll", schedule)
        root.removeEventListener("keydown", key)
        root.removeEventListener("pointerdown", pointerDown)
        root.removeEventListener("pointermove", pointerMove)
        root.removeEventListener("pointerup", pointerUp)
        root.removeEventListener("pointercancel", cancel)
        root.removeEventListener("lostpointercapture", cancel)
        root.removeEventListener("pointerleave", leave)
      }
    },
    [engine, initialCell, initialSelection, layout, scroller, selectedRef],
  )

  return (
    <div {...stylex.props(s.sheetStage)}>
      <div
        ref={attachGrid}
        dir="ltr"
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        role="grid"
        aria-label={layout.info.sheetNames[layout.info.activeSheet]}
        data-sheet={layout.info.activeSheet}
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={lastCell.row + 1}
        aria-colcount={lastCell.col + 1}
        aria-activedescendant={`office-cell-${String(active.row)}-${String(active.col)}`}
        {...stylex.props(s.sheetScroller)}
      >
        <div ref={spacer} aria-hidden="true" {...stylex.props(s.sheetSpacer)} />
        <div aria-hidden="true" {...stylex.props(s.sheetSticky)}>
          <canvas ref={canvas} {...stylex.props(s.sheetCanvas)} />
          <div
            ref={columnHeaderBand}
            {...stylex.props(s.sheetColumnHeaderBand)}
          />
          <div ref={rowHeaderBand} {...stylex.props(s.sheetRowHeaderBand)} />
        </div>
        <div {...stylex.props(s.srOnly)}>
          {[...new Set(reader.map((cell) => cell.row))].map((row) => (
            <div key={row} role="row" aria-rowindex={row + 1}>
              {reader
                .filter((cell) => cell.row === row)
                .map((cell) => (
                  <span
                    key={cell.col}
                    role="gridcell"
                    id={`office-cell-${String(cell.row)}-${String(cell.col)}`}
                    aria-colindex={cell.col + 1}
                    aria-label={`${columnName(cell.col)}${String(cell.row + 1)}`}
                  >
                    {cell.text}
                  </span>
                ))}
            </div>
          ))}
        </div>
      </div>
      {notice ? (
        <div role="status" {...stylex.props(s.notice)}>
          {notice}
        </div>
      ) : null}
    </div>
  )
}
