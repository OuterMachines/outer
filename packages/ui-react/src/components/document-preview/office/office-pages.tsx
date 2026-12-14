// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import * as stylex from "@stylexjs/stylex"
import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import { flushSync } from "react-dom"
import { WorkerClosedError } from "#internal/office-preview/worker-rpc"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import { styles as media } from "#components/document-preview/document-preview.stylex"
import { ZoomControls } from "#components/document-preview/zoom-controls"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import type {
  OfficePagePicker,
  OfficePagePoint,
} from "#internal/office-preview/office-comment"
import {
  attachPinchZoom,
  centerOf,
  clampZoom,
  zoomKeepingPoint,
  type ZoomRange,
} from "#internal/pinch-zoom/pinch-zoom"

type PageSize = {
  readonly width: number
  readonly height: number
  readonly background?: string | undefined
}

const PAGES_ZOOM: ZoomRange = { min: 0.5, max: 4 }
const RASTER_SETTLE_MS = 150
const MAX_CANVAS_PIXELS = 8192

const nearestRow = (
  rows: Iterable<HTMLDivElement>,
  clientY: number,
): HTMLDivElement | undefined => {
  let nearest: HTMLDivElement | undefined
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const row of rows) {
    const rect = row.getBoundingClientRect()
    const distance =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0
    if (distance < nearestDistance) {
      nearest = row
      nearestDistance = distance
    }
  }
  return nearest
}

const pagePoint = (event: {
  readonly target: EventTarget
  readonly clientX: number
  readonly clientY: number
}): OfficePagePoint | undefined => {
  const row =
    event.target instanceof Element
      ? event.target.closest<HTMLDivElement>("[data-office-page]")
      : null
  if (!row) return undefined
  const index = Number(row.dataset["officePage"])
  const rect = row.getBoundingClientRect()
  if (!Number.isInteger(index) || rect.width <= 0 || rect.height <= 0) {
    return undefined
  }
  return {
    index,
    row,
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    clientX: event.clientX,
    clientY: event.clientY,
  }
}

export type PaintPage = (
  index: number,
  canvas: HTMLCanvasElement,
  scale: number,
  signal: AbortSignal,
) => Promise<void>

export function OfficePages({
  pages,
  paint,
  kind,
  overlay,
  footer,
  scrollRef,
  picker,
  onPageChange,
  onError,
}: {
  readonly pages: ReadonlyArray<PageSize>
  readonly paint: PaintPage
  readonly kind: "slide" | "page"
  readonly overlay?: (index: number) => ReactNode
  readonly footer?: (index: number) => ReactNode
  readonly scrollRef?: RefObject<((index: number, y?: number) => void) | null>
  readonly picker?: OfficePagePicker | undefined
  readonly onPageChange?: (index: number) => void
  readonly onError: (error: Error) => void
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const rows = useRef(new Map<number, HTMLDivElement>())
  const [width, setWidth] = useState(0)
  const [settledWidth, setSettledWidth] = useState(0)
  const [mounted, setMounted] = useState(6)
  const [zoom, setZoom] = useState(1)
  const [settledZoom, setSettledZoom] = useState(1)
  const zoomSettleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )

  const pendingScroll = useRef<
    | { readonly index: number; readonly y: number; readonly top: number }
    | undefined
  >(undefined)
  const programmaticScrollTop = useRef<number | undefined>(undefined)

  if ((pendingScroll.current?.index ?? 0) >= pages.length) {
    pendingScroll.current = undefined
  }

  const zoomAt = useCallback(
    (factor: number, clientX: number, clientY: number) => {
      const root = scrollerRef.current
      if (!root) return
      let next = 1
      const apply = () =>
        setZoom((value) => {
          next = clampZoom(value * factor, PAGES_ZOOM)
          return next
        })
      const anchor = nearestRow(rows.current.values(), clientY)
      pendingScroll.current = undefined
      if (anchor) {
        zoomKeepingPoint(root, anchor, clientX, clientY, apply)
      } else {
        flushSync(apply)
      }
      if (zoomSettleTimer.current !== undefined) {
        clearTimeout(zoomSettleTimer.current)
      }
      zoomSettleTimer.current = setTimeout(
        () => setSettledZoom(next),
        RASTER_SETTLE_MS,
      )
    },
    [],
  )

  const zoomAtCenter = (factor: number) => {
    const root = scrollerRef.current
    if (!root) return
    const center = centerOf(root)
    zoomAt(factor, center.clientX, center.clientY)
  }

  const attachScroller = useCallback(
    (root: HTMLDivElement | null) => {
      scrollerRef.current = root
      if (!root) return undefined
      setWidth(root.clientWidth)
      setSettledWidth(root.clientWidth)
      let timer: ReturnType<typeof setTimeout> | undefined
      const observer = new ResizeObserver(([entry]) => {
        if (!entry) return
        const next = entry.contentRect.width
        setWidth(next)
        if (timer !== undefined) clearTimeout(timer)
        timer = setTimeout(() => setSettledWidth(next), RASTER_SETTLE_MS)
      })
      observer.observe(root)
      const detachPinch = attachPinchZoom(root, (gesture) =>
        zoomAt(gesture.factor, gesture.clientX, gesture.clientY),
      )
      return () => {
        if (timer !== undefined) clearTimeout(timer)
        if (zoomSettleTimer.current !== undefined) {
          clearTimeout(zoomSettleTimer.current)
        }
        observer.disconnect()
        detachPinch()
      }
    },
    [zoomAt],
  )

  const scheduleMorePages = useCallback(
    (column: HTMLDivElement | null) => {
      if (!column || mounted >= pages.length) return undefined
      const timer = setTimeout(
        () => setMounted((count) => Math.min(pages.length, count + 50)),
        0,
      )
      return () => clearTimeout(timer)
    },
    [mounted, pages.length],
  )

  const cancelPendingScroll = () => {
    pendingScroll.current = undefined
  }

  const horizontalInset = kind === "slide" ? 28 : 48
  const maxScale = kind === "slide" ? 2 : 1.15

  const scrollToRow = useCallback(
    (row: HTMLDivElement, page: PageSize, y: number) => {
      const root = scrollerRef.current
      if (!root) return
      const before = root.scrollTop
      const pageScale =
        page.width > 0
          ? Math.min(
              maxScale,
              Math.max(0, width - horizontalInset) / page.width,
            ) * zoom
          : 1
      root.scrollTo({ top: Math.max(0, row.offsetTop + y * pageScale - 16) })
      if (root.scrollTop !== before) {
        programmaticScrollTop.current = root.scrollTop
      }
    },
    [horizontalInset, maxScale, width, zoom],
  )

  useImperativeHandle(
    scrollRef,
    () =>
      (index: number, y = 0) => {
        const row = rows.current.get(index)
        const page = pages[index]
        pendingScroll.current =
          row && page
            ? undefined
            : { index, y, top: scrollerRef.current?.scrollTop ?? 0 }
        if (row && page) scrollToRow(row, page, y)
      },
    [pages, scrollToRow],
  )

  const registerRow = useCallback(
    (index: number, element: HTMLDivElement | null) => {
      if (!element) {
        rows.current.delete(index)
        return
      }
      rows.current.set(index, element)
      const pending = pendingScroll.current
      if (pending?.index !== index) return
      pendingScroll.current = undefined
      const page = pages[index]
      if (page && scrollerRef.current?.scrollTop === pending.top) {
        scrollToRow(element, page, pending.y)
      }
    },
    [pages, scrollToRow],
  )

  return (
    <div {...stylex.props(s.pagesFrame)}>
      <div
        ref={attachScroller}
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        data-office-pages=""
        {...stylex.props(s.pagesScroller)}
        onWheel={cancelPendingScroll}
        onPointerDown={cancelPendingScroll}
        onKeyDown={cancelPendingScroll}
        onScroll={() => {
          const root = scrollerRef.current
          if (!root) return
          const programmaticTop = programmaticScrollTop.current
          if (programmaticTop !== undefined) {
            programmaticScrollTop.current = undefined
            if (Math.abs(root.scrollTop - programmaticTop) <= 1) return
          }
          if (!onPageChange) return
          if (
            root.scrollHeight > root.clientHeight &&
            root.scrollTop + root.clientHeight >= root.scrollHeight - 1
          ) {
            onPageChange(Math.min(mounted, pages.length) - 1)
            return
          }
          for (const [index, row] of [...rows.current].sort(
            ([a], [b]) => a - b,
          )) {
            if (row.offsetTop + row.offsetHeight > root.scrollTop + 24) {
              onPageChange(index)
              break
            }
          }
        }}
      >
        <div
          ref={scheduleMorePages}
          {...stylex.props(
            kind === "slide" ? s.slidesColumn : s.pagesColumn,
            picker !== undefined && s.picking,
          )}
          onPointerMove={
            picker === undefined
              ? undefined
              : (event) => picker.hover(pagePoint(event))
          }
          onPointerLeave={
            picker === undefined ? undefined : () => picker.hover(undefined)
          }
          onClickCapture={
            picker === undefined
              ? undefined
              : (event) => {
                  const point = pagePoint(event)
                  if (!point) return
                  event.preventDefault()
                  event.stopPropagation()
                  picker.pick(point)
                }
          }
        >
          {pages.slice(0, mounted).map((page, index) => {
            const scale =
              page.width > 0
                ? Math.min(
                    maxScale,
                    Math.max(0, width - horizontalInset) / page.width,
                  ) * zoom
                : 0
            const rasterScale =
              page.width > 0
                ? Math.min(
                    Math.min(
                      maxScale,
                      Math.max(0, (settledWidth || width) - horizontalInset) /
                        page.width,
                    ) * settledZoom,
                    MAX_CANVAS_PIXELS /
                      (page.width * (window.devicePixelRatio || 1)),
                  )
                : 0
            return (
              <OfficePage
                key={index}
                page={page}
                index={index}
                root={scrollerRef}
                register={registerRow}
                scale={scale}
                rasterScale={rasterScale}
                paint={paint}
                kind={kind}
                overlay={overlay}
                footer={footer}
                onError={onError}
              />
            )
          })}
        </div>
      </div>
      <div
        {...stylex.props(p0.glass, media.mediaToolbar)}
        role="toolbar"
        aria-label={kind === "slide" ? "Slide controls" : "Page controls"}
      >
        <ZoomControls
          zoom={zoom}
          range={PAGES_ZOOM}
          onZoomBy={zoomAtCenter}
          onReset={() => zoomAtCenter(1 / zoom)}
        />
      </div>
    </div>
  )
}

function OfficePage({
  page,
  index,
  root,
  register,
  scale,
  rasterScale,
  paint,
  kind,
  overlay,
  footer,
  onError,
}: {
  readonly page: PageSize
  readonly index: number
  readonly root: RefObject<HTMLDivElement | null>
  readonly register: (index: number, element: HTMLDivElement | null) => void
  readonly scale: number
  readonly rasterScale: number
  readonly paint: PaintPage
  readonly kind: "slide" | "page"
  readonly overlay?: (index: number) => ReactNode
  readonly footer?: (index: number) => ReactNode
  readonly onError: (error: Error) => void
}) {
  const [near, setNear] = useState(false)
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1)

  const attachRow = useCallback(
    (element: HTMLDivElement | null) => {
      register(index, element)
      if (!element) return undefined
      const observer = new IntersectionObserver(
        ([entry]) => setNear(entry?.isIntersecting ?? false),
        { root: root.current, rootMargin: "100% 0px" },
      )
      observer.observe(element)
      const query = matchMedia(`(resolution: ${String(ratio)}dppx)`)
      const onRatioChange = () => setRatio(window.devicePixelRatio || 1)
      query.addEventListener("change", onRatioChange)
      return () => {
        observer.disconnect()
        query.removeEventListener("change", onRatioChange)
        register(index, null)
      }
    },
    [index, ratio, register, root],
  )

  const attachCanvas = useCallback(
    (target: HTMLCanvasElement | null) => {
      if (!target) return undefined
      if (!near) {
        target.width = 0
        target.height = 0
        return undefined
      }
      if (ratio <= 0 || rasterScale <= 0) return undefined
      const controller = new AbortController()
      void paint(index, target, rasterScale, controller.signal).catch(
        (cause) => {
          if (
            !controller.signal.aborted &&
            !(cause instanceof WorkerClosedError)
          ) {
            onError(cause instanceof Error ? cause : new Error(String(cause)))
          }
        },
      )
      return () => controller.abort()
    },
    [index, near, onError, paint, rasterScale, ratio],
  )

  return (
    <div
      {...stylex.props(s.pageWrapper)}
      style={{ width: Math.max(0, page.width * scale) }}
    >
      <div
        ref={attachRow}
        role="group"
        data-office-page={index}
        aria-label={
          kind === "slide"
            ? `Slide ${String(index + 1)}`
            : `Page ${String(index + 1)}`
        }
        {...stylex.props(s.pageSurface)}
        style={{
          width: Math.max(0, page.width * scale),
          height: Math.max(0, page.height * scale),
          background: page.background ?? "#ffffff",
        }}
      >
        <canvas
          ref={attachCanvas}
          aria-hidden="true"
          {...stylex.props(s.pageCanvas)}
        />
        {near ? overlay?.(index) : null}
      </div>
      {footer?.(index)}
    </div>
  )
}
