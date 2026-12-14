// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import * as stylex from "@stylexjs/stylex"
import { Fragment, useCallback, useRef, useState } from "react"
import {
  OfficePages,
  type PaintPage,
} from "#components/document-preview/office/office-pages"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import { rasterize } from "#internal/office-preview/vector-pictures"
import {
  layerFont,
  lineHeight,
  type WordLink,
  type WordMethods,
  type WordPageSize,
  type WordSpan,
} from "#internal/office-preview/word-protocol"
import {
  createWorkerClient,
  type WorkerClient,
} from "#internal/office-preview/worker-rpc"
import {
  commentExcerpt,
  commentTargetId,
  pageFractionRect,
  unionRect,
  type OfficeCommentPicking,
  type OfficeCommentTarget,
  type OfficePagePicker,
  type OfficePagePoint,
} from "#internal/office-preview/office-comment"

type Opened = {
  readonly pages: ReadonlyArray<WordPageSize>
  readonly paint: PaintPage
  readonly engine: WorkerClient<WordMethods>
}

const LINE_REACH = 8
const WHOLE_PAGE = { left: 0, top: 0, width: 1, height: 1 }

type DescribedPoint = {
  readonly key: string
  readonly target: OfficeCommentTarget
}

const selectionTarget = (
  point: OfficePagePoint,
  page: string,
): DescribedPoint | undefined => {
  const selection = point.row.ownerDocument.getSelection()
  if (
    !selection ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !point.row.contains(selection.anchorNode)
  ) {
    return undefined
  }
  const text = selection.toString()
  if (text.trim().length === 0) return undefined
  const range = selection.getRangeAt(0).cloneRange()
  selection.removeAllRanges()
  const label = `${page} · ${commentExcerpt(text)}`
  return {
    key: label,
    target: {
      id: commentTargetId(),
      label,
      locate: () => unionRect(range.getClientRects()),
    },
  }
}

const verticalDistance = (rect: DOMRect, clientY: number) =>
  clientY < rect.top
    ? rect.top - clientY
    : clientY > rect.bottom
      ? clientY - rect.bottom
      : 0

const lineTarget = (point: OfficePagePoint, page: string): DescribedPoint => {
  const spans = Array.from(
    point.row.querySelectorAll<HTMLElement>("[data-word-span]"),
    (element) => ({ element, rect: element.getBoundingClientRect() }),
  ).filter((span) => span.rect.width > 0 && span.rect.height > 0)
  const nearest = spans
    .map((span) => ({
      span,
      distance: verticalDistance(span.rect, point.clientY),
    }))
    .filter((entry) => entry.distance <= LINE_REACH)
    .sort((a, b) => a.distance - b.distance)[0]
  if (!nearest) {
    return {
      key: page,
      target: {
        id: commentTargetId(),
        label: page,
        locate: () => pageFractionRect(point.row, WHOLE_PAGE),
      },
    }
  }
  const middle = nearest.span.rect.top + nearest.span.rect.height / 2
  const line = spans
    .filter((span) => span.rect.top <= middle && span.rect.bottom >= middle)
    .sort((a, b) => a.rect.left - b.rect.left)
  const text = line.map((span) => span.element.textContent ?? "").join(" ")
  const label =
    text.trim().length === 0 ? page : `${page} · ${commentExcerpt(text)}`
  return {
    key: `${label}:${String(Math.round(middle))}`,
    target: {
      id: commentTargetId(),
      label,
      locate: () =>
        unionRect(line.map((span) => span.element.getBoundingClientRect())),
    },
  }
}

export default function WordDocumentPreview({
  bytes,
  picking,
  onDetails,
  onError,
}: {
  readonly bytes: ArrayBuffer
  readonly picking?: OfficeCommentPicking | undefined
  readonly onDetails: (text: string) => void
  readonly onError: (cause: Error) => void
}) {
  const [opened, setOpened] = useState<Opened>()
  const scroll = useRef<((index: number, y?: number) => void) | null>(null)
  const viewRef = useRef<HTMLDivElement | null>(null)
  const hoveredKey = useRef("")
  const following = useRef<{
    request: number
    laidOut: boolean
    pending?: string | undefined
    top?: number | undefined
  }>({ request: 0, laidOut: false })

  const attachWorker = useCallback(
    (element: HTMLDivElement | null) => {
      viewRef.current = element
      if (!element) return undefined
      setOpened(undefined)

      const controller = new AbortController()
      const bookmarks = following.current
      bookmarks.request += 1
      bookmarks.laidOut = false
      bookmarks.pending = undefined

      const worker = new Worker(
        new URL("./document.worker.ts", import.meta.url),
        { type: "module" },
      )
      const engine = createWorkerClient<WordMethods>(worker)
      const fail = (cause: Error | Event) => {
        if (controller.signal.aborted) return
        onError(
          cause instanceof Error
            ? cause
            : new Error("Could not render this Word document."),
        )
      }
      worker.addEventListener("error", fail)
      worker.addEventListener("messageerror", fail)

      const paint = async (
        index: number,
        canvas: HTMLCanvasElement,
        scale: number,
        signal: AbortSignal,
        again = false,
      ): Promise<void> => {
        const painted = await engine.call(
          "paint",
          { index, scale, ratio: window.devicePixelRatio || 1 },
          { key: `paint:${String(index)}`, signal },
        )
        void engine
          .call("build", { index: index + 1 }, { key: "build", signal })
          .catch(() => undefined)
        if (!painted) return
        const context = canvas.getContext("bitmaprenderer")
        if (!context || signal.aborted) {
          painted.bitmap.close()
          return
        }
        canvas.width = painted.bitmap.width
        canvas.height = painted.bitmap.height
        context.transferFromImageBitmap(painted.bitmap)
        if (again || painted.vectors.length === 0) return
        const bitmaps = await Promise.all(painted.vectors.map(rasterize))
        if (signal.aborted) {
          for (const value of bitmaps) value.bitmap?.close()
          return
        }
        await engine.call("vectors", bitmaps, {
          transfer: bitmaps.flatMap((value) =>
            value.bitmap ? [value.bitmap] : [],
          ),
          signal,
        })
        if (!signal.aborted) await paint(index, canvas, scale, signal, true)
      }

      const buffer = bytes.slice(0)
      void engine
        .call(
          "open",
          { bytes: buffer },
          { transfer: [buffer], signal: controller.signal },
        )
        .then(async (first) => {
          if (controller.signal.aborted) return
          setOpened({ pages: first.pages, paint, engine })
          onDetails(
            first.loading
              ? `${String(first.pages.length)}+ pages`
              : first.pages.length === 1
                ? "1 page"
                : `${String(first.pages.length)} pages`,
          )
          bookmarks.laidOut = !first.loading
          if (!first.loading) return

          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
          while (!controller.signal.aborted) {
            const step = await engine.call("layout", undefined, {
              signal: controller.signal,
            })
            if (!step.done) continue
            if (step.pages.length > 1000) {
              throw new Error("Preview is limited to 1,000 pages.")
            }
            setOpened({ pages: step.pages, paint, engine })
            onDetails(
              step.pages.length === 1
                ? "1 page"
                : `${String(step.pages.length)} pages`,
            )
            bookmarks.laidOut = true
            const { pending, request } = bookmarks
            bookmarks.pending = undefined
            if (pending === undefined) break
            const target = await engine.call("bookmark", { name: pending })
            if (
              target &&
              request === bookmarks.request &&
              bookmarks.top === scrollTop(viewRef.current)
            ) {
              scroll.current?.(target.index, target.y)
            }
            break
          }
        })
        .catch((cause) =>
          fail(cause instanceof Error ? cause : new Error(String(cause))),
        )

      return () => {
        controller.abort()
        engine.close()
      }
    },
    [bytes, onDetails, onError],
  )

  const follow = (link: WordLink) => {
    if (!opened) return
    if (link.kind === "external") {
      window.open(link.url, "_blank", "noopener,noreferrer")
      return
    }
    const bookmarks = following.current
    const request = ++bookmarks.request
    bookmarks.pending = undefined
    bookmarks.top = scrollTop(viewRef.current)
    const find = () => opened.engine.call("bookmark", { name: link.bookmark })
    const laidOut = bookmarks.laidOut
    void find()
      .then(async (found) => {
        if (request !== bookmarks.request) return
        if (!found && !bookmarks.laidOut) {
          bookmarks.pending = link.bookmark
          return
        }
        const target = found ?? (laidOut ? undefined : await find())
        if (
          target &&
          request === bookmarks.request &&
          bookmarks.top === scrollTop(viewRef.current)
        ) {
          scroll.current?.(target.index, target.y)
        }
      })
      .catch((cause) =>
        onError(cause instanceof Error ? cause : new Error(String(cause))),
      )
  }

  const cancelFollowingOnMove = () => {
    const bookmarks = following.current
    if (scrollTop(viewRef.current) === bookmarks.top) return
    bookmarks.request += 1
    bookmarks.pending = undefined
  }

  const picker: OfficePagePicker | undefined =
    picking === undefined
      ? undefined
      : {
          hover: (point) => {
            if (!point) {
              hoveredKey.current = ""
              picking.onHover(undefined)
              return
            }
            const described = lineTarget(
              point,
              `Page ${String(point.index + 1)}`,
            )
            if (described.key === hoveredKey.current) return
            hoveredKey.current = described.key
            picking.onHover(described.target)
          },
          pick: (point) => {
            hoveredKey.current = ""
            const page = `Page ${String(point.index + 1)}`
            picking.onPick(
              (selectionTarget(point, page) ?? lineTarget(point, page)).target,
            )
          },
        }

  return (
    <div
      ref={attachWorker}
      tabIndex={-1}
      {...stylex.props(s.root)}
      onScrollCapture={cancelFollowingOnMove}
    >
      {!opened ? (
        <div {...stylex.props(s.centered)}>
          <p {...stylex.props(s.statusText)} role="status">
            Loading document…
          </p>
        </div>
      ) : (
        <OfficePages
          pages={opened.pages}
          paint={opened.paint}
          kind="page"
          scrollRef={scroll}
          picker={picker}
          onError={onError}
          overlay={(index) => (
            <>
              <WordTextLayer
                engine={opened.engine}
                index={index}
                page={opened.pages[index]}
                follow={follow}
              />
              {opened.pages.length > 1 ? (
                <div {...stylex.props(s.pageBadgeGroup)}>
                  <span {...stylex.props(s.pageBadge)}>
                    {`${String(index + 1)} / ${String(opened.pages.length)}`}
                  </span>
                </div>
              ) : null}
            </>
          )}
        />
      )}
    </div>
  )
}

function scrollTop(view: HTMLElement | null): number | undefined {
  return view?.querySelector("[data-office-pages]")?.scrollTop
}

function WordTextLayer({
  engine,
  index,
  page,
  follow,
}: {
  readonly engine: Opened["engine"]
  readonly index: number
  readonly page: WordPageSize | undefined
  readonly follow: (link: WordLink) => void
}) {
  const [spans, setSpans] = useState<ReadonlyArray<WordSpan>>([])

  const attachLayer = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !page) return undefined
      const controller = new AbortController()
      void engine
        .call("text", { index }, { signal: controller.signal })
        .then(setSpans)
        .catch(() => undefined)
      return () => controller.abort()
    },
    [engine, index, page],
  )

  return (
    <div
      ref={attachLayer}
      {...stylex.props(s.textLayer)}
      style={{ fontFamily: layerFont, fontSize: 0, lineHeight }}
    >
      {spans.map((span, spanIndex) => (
        <Fragment key={spanIndex}>
          <span
            data-word-span=""
            dir={span.dir}
            role={span.link ? "link" : undefined}
            tabIndex={span.link ? 0 : undefined}
            title={span.title}
            aria-label={span.title}
            {...stylex.props(s.textSpan)}
            style={{
              left: `${String(span.left * 100)}%`,
              top: `${String(span.top * 100)}%`,
              fontSize: `${String(span.size * 100)}cqw`,
              transform: span.transform,
              cursor: span.link ? "pointer" : "text",
            }}
            onClick={(event) => {
              if (
                span.link &&
                event.button === 0 &&
                (getSelection()?.isCollapsed ?? true)
              ) {
                follow(span.link)
              }
            }}
            onKeyDown={(event) => {
              if (span.link && event.key === "Enter") {
                event.preventDefault()
                follow(span.link)
              }
            }}
          >
            {span.text}
          </span>
          {span.after === "br" ? <br /> : span.after === "tab" ? "\t" : null}
        </Fragment>
      ))}
    </div>
  )
}
