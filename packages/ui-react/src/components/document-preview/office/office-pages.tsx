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
import { WorkerClosedError } from "#internal/office-preview/worker-rpc"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"

type PageSize = {
  readonly width: number
  readonly height: number
  readonly background?: string | undefined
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
  onPageChange,
  onError,
}: {
  readonly pages: ReadonlyArray<PageSize>
  readonly paint: PaintPage
  readonly kind: "slide" | "page"
  readonly overlay?: (index: number) => ReactNode
  readonly footer?: (index: number) => ReactNode
  readonly scrollRef?: RefObject<((index: number, y?: number) => void) | null>
  readonly onPageChange?: (index: number) => void
  readonly onError: (error: Error) => void
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const rows = useRef(new Map<number, HTMLDivElement>())
  const [width, setWidth] = useState(0)
  const [settledWidth, setSettledWidth] = useState(0)
  const [mounted, setMounted] = useState(6)

  const pendingScroll = useRef<
    | { readonly index: number; readonly y: number; readonly top: number }
    | undefined
  >(undefined)
  const programmaticScrollTop = useRef<number | undefined>(undefined)

  if ((pendingScroll.current?.index ?? 0) >= pages.length) {
    pendingScroll.current = undefined
  }

  const attachScroller = useCallback((root: HTMLDivElement | null) => {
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
      timer = setTimeout(() => setSettledWidth(next), 150)
    })
    observer.observe(root)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      observer.disconnect()
    }
  }, [])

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

  const horizontalInset = kind === "slide" ? 24 : 48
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
            )
          : 1
      root.scrollTo({ top: Math.max(0, row.offsetTop + y * pageScale - 16) })
      if (root.scrollTop !== before) {
        programmaticScrollTop.current = root.scrollTop
      }
    },
    [horizontalInset, maxScale, width],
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
        {...stylex.props(kind === "slide" ? s.slidesColumn : s.pagesColumn)}
      >
        {pages.slice(0, mounted).map((page, index) => {
          const scale =
            page.width > 0
              ? Math.min(
                  maxScale,
                  Math.max(0, width - horizontalInset) / page.width,
                )
              : 0
          const rasterScale =
            page.width > 0
              ? Math.min(
                  maxScale,
                  Math.max(0, (settledWidth || width) - horizontalInset) /
                    page.width,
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
