// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState } from "react"
import {
  OfficePages,
  type PaintPage,
} from "#components/document-preview/office/office-pages"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import {
  commentExcerpt,
  commentTargetId,
  pageFractionRect,
  type OfficeCommentPicking,
  type OfficeCommentTarget,
  type OfficePagePicker,
  type OfficePagePoint,
} from "#internal/office-preview/office-comment"
import type {
  SlideMethods,
  SlideSummary,
  SlideTarget,
} from "#internal/office-preview/slide-protocol"
import { rasterize } from "#internal/office-preview/vector-pictures"
import { createWorkerClient } from "#internal/office-preview/worker-rpc"

type Opened = {
  readonly slides: ReadonlyArray<SlideSummary>
  readonly paint: PaintPage
  readonly targets: (index: number) => Promise<ReadonlyArray<SlideTarget>>
}

const BACKGROUND_COVERAGE = 0.95

const describeSlideTarget = (target: SlideTarget) =>
  `${target.kind} ${commentExcerpt(target.name)}`

const slideTargetAt = (
  targets: ReadonlyArray<SlideTarget>,
  x: number,
  y: number,
) => {
  let found: SlideTarget | undefined
  let foundArea = Number.POSITIVE_INFINITY
  for (const target of targets) {
    const area = target.width * target.height
    if (
      area >= BACKGROUND_COVERAGE ||
      x < target.left ||
      x > target.left + target.width ||
      y < target.top ||
      y > target.top + target.height
    ) {
      continue
    }
    if (
      area < foundArea ||
      (area === foundArea && target.kind === "text" && found?.kind !== "text")
    ) {
      found = target
      foundArea = area
    }
  }
  return found
}

const WHOLE_SLIDE = { left: 0, top: 0, width: 1, height: 1 }

export default function PresentationPreview({
  bytes,
  showNotes = false,
  picking,
  onHasNotesChange,
  onDetails,
  onError,
}: {
  readonly bytes: ArrayBuffer
  readonly showNotes?: boolean
  readonly picking?: OfficeCommentPicking | undefined
  readonly onHasNotesChange?: (hasNotes: boolean) => void
  readonly onDetails: (text: string) => void
  readonly onError: (cause: Error) => void
}) {
  const [opened, setOpened] = useState<Opened>()
  const [page, setPage] = useState(0)
  const [failed, setFailed] = useState<Readonly<Record<number, boolean>>>({})
  const scroll = useRef<((index: number, y?: number) => void) | null>(null)
  const hovered = useRef({
    key: "",
    sequence: 0,
  })

  const attachWorker = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      setOpened(undefined)
      setFailed({})
      setPage(0)
      const controller = new AbortController()
      const worker = new Worker(
        new URL("./presentation.worker.ts", import.meta.url),
        { type: "module" },
      )
      const engine = createWorkerClient<SlideMethods>(worker)
      const fail = (cause: Error | Event) => {
        if (controller.signal.aborted) return
        onError(
          cause instanceof Error
            ? cause
            : new Error("Could not render this presentation."),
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
        const result = await engine.call(
          "paint",
          { index, density: (window.devicePixelRatio || 1) * scale },
          { key: `slide:${String(index)}`, signal },
        )
        if (signal.aborted || result.kind === "cancelled") {
          if (result.kind === "painted") result.bitmap.close()
          return
        }
        setFailed((previous) => ({
          ...previous,
          [index]: result.kind === "failed",
        }))
        if (result.kind === "failed") return
        const context = canvas.getContext("bitmaprenderer")
        if (!context) {
          result.bitmap.close()
          throw new Error("This browser cannot draw slides.")
        }
        canvas.width = result.bitmap.width
        canvas.height = result.bitmap.height
        context.transferFromImageBitmap(result.bitmap)
        if (again || result.vectors.length === 0) return
        const bitmaps = await Promise.all(result.vectors.map(rasterize))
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

      const targetsByIndex = new Map<
        number,
        Promise<ReadonlyArray<SlideTarget>>
      >()
      const targets = (index: number) => {
        const cached = targetsByIndex.get(index)
        if (cached) return cached
        const loaded = engine
          .call("targets", { index }, { signal: controller.signal })
          .catch((): ReadonlyArray<SlideTarget> => [])
        targetsByIndex.set(index, loaded)
        return loaded
      }

      const copy = bytes.slice(0)
      void engine
        .call(
          "open",
          { bytes: copy },
          { transfer: [copy], signal: controller.signal },
        )
        .then((slides) => {
          if (controller.signal.aborted) return
          if (slides.length === 0 || slides.length > 500) {
            throw new Error(
              "Preview is limited to presentations with 1 to 500 slides.",
            )
          }
          setOpened({ slides, paint, targets })
          onHasNotesChange?.(slides.some((slide) => Boolean(slide.notes)))
          onDetails(
            slides.length === 1 ? "1 slide" : `${String(slides.length)} slides`,
          )
        })
        .catch((cause) =>
          fail(cause instanceof Error ? cause : new Error(String(cause))),
        )

      return () => {
        controller.abort()
        engine.close()
      }
    },
    [bytes, onDetails, onError, onHasNotesChange],
  )

  const describePoint = async (
    point: OfficePagePoint,
  ): Promise<{
    readonly key: string
    readonly target: OfficeCommentTarget
  }> => {
    const found = opened
      ? slideTargetAt(await opened.targets(point.index), point.x, point.y)
      : undefined
    const slide = `Slide ${String(point.index + 1)}`
    const box = found ?? WHOLE_SLIDE
    const label = found ? `${slide} · ${describeSlideTarget(found)}` : slide
    return {
      key: `${String(point.index)}:${label}:${String(box.left)}:${String(box.top)}`,
      target: {
        id: commentTargetId(),
        label,
        locate: () => pageFractionRect(point.row, box),
      },
    }
  }

  const picker: OfficePagePicker | undefined =
    picking === undefined || opened === undefined
      ? undefined
      : {
          hover: (point) => {
            const sequence = hovered.current.sequence + 1
            hovered.current = { key: hovered.current.key, sequence }
            if (!point) {
              hovered.current = { key: "", sequence }
              picking.onHover(undefined)
              return
            }
            void describePoint(point).then((described) => {
              if (
                hovered.current.sequence !== sequence ||
                hovered.current.key === described.key
              ) {
                return
              }
              hovered.current = { key: described.key, sequence }
              picking.onHover(described.target)
            })
          },
          pick: (point) => {
            hovered.current = {
              key: "",
              sequence: hovered.current.sequence + 1,
            }
            void describePoint(point).then((described) =>
              picking.onPick(described.target),
            )
          },
        }

  const select = (index: number) => {
    if (!opened) return
    const clamped = Math.max(0, Math.min(opened.slides.length - 1, index))
    setPage(clamped)
    scroll.current?.(clamped)
  }

  return (
    <div
      ref={attachWorker}
      {...stylex.props(s.root)}
      onKeyDown={(event) => {
        if (!opened || event.metaKey || event.ctrlKey || event.altKey) return
        if (event.key === "ArrowLeft" && page > 0) {
          event.preventDefault()
          select(page - 1)
        } else if (
          event.key === "ArrowRight" &&
          page + 1 < opened.slides.length
        ) {
          event.preventDefault()
          select(page + 1)
        }
      }}
    >
      {!opened ? (
        <div {...stylex.props(s.centered)}>
          <p {...stylex.props(s.statusText)} role="status">
            Loading presentation…
          </p>
        </div>
      ) : (
        <OfficePages
          pages={opened.slides}
          paint={opened.paint}
          kind="slide"
          scrollRef={scroll}
          picker={picker}
          onPageChange={setPage}
          onError={onError}
          overlay={(index) => {
            const slide = opened.slides[index]
            return (
              <>
                {slide?.hidden ? <div {...stylex.props(s.hiddenMask)} /> : null}
                {failed[index] ? (
                  <p role="status" {...stylex.props(s.failedOverlay)}>
                    This slide could not be drawn.
                  </p>
                ) : null}
                <div {...stylex.props(s.pageBadgeGroup)}>
                  {slide?.hidden ? (
                    <span {...stylex.props(s.pageBadge)}>Hidden</span>
                  ) : null}
                  <span {...stylex.props(s.pageBadge)}>
                    {`${String(index + 1)} / ${String(opened.slides.length)}`}
                  </span>
                </div>
              </>
            )
          }}
          footer={(index) => {
            if (!showNotes) return null
            const slide = opened.slides[index]
            return slide?.notes ? (
              <div {...stylex.props(s.slideFooter)}>
                <p
                  role="note"
                  aria-label="Speaker notes"
                  {...stylex.props(s.slideNote)}
                >
                  {slide.notes}
                </p>
              </div>
            ) : null
          }}
        />
      )}
    </div>
  )
}
