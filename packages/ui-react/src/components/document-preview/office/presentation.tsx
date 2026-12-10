// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState } from "react"
import { IconButton } from "#components/icon-button/icon-button"
import {
  OfficePages,
  type PaintPage,
} from "#components/document-preview/office/office-pages"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import type {
  SlideMethods,
  SlideSummary,
} from "#internal/office-preview/slide-protocol"
import { rasterize } from "#internal/office-preview/vector-pictures"
import { createWorkerClient } from "#internal/office-preview/worker-rpc"

type Opened = {
  readonly slides: ReadonlyArray<SlideSummary>
  readonly paint: PaintPage
}

export default function PresentationPreview({
  bytes,
  onDetails,
  onError,
}: {
  readonly bytes: ArrayBuffer
  readonly onDetails: (text: string) => void
  readonly onError: (cause: Error) => void
}) {
  const [opened, setOpened] = useState<Opened>()
  const [page, setPage] = useState(0)
  const [failed, setFailed] = useState<Readonly<Record<number, boolean>>>({})
  const scroll = useRef<((index: number, y?: number) => void) | null>(null)

  const attachWorker = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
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
          setOpened({ slides, paint })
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
    [bytes, onDetails, onError],
  )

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
        <>
          <div {...stylex.props(s.subheader)}>
            <IconButton
              icon="back"
              label="Previous slide"
              size="compact"
              disabled={page === 0}
              onPress={() => select(page - 1)}
            />
            <span {...stylex.props(s.navLabel)} aria-live="polite">
              {`Slide ${String(page + 1)} of ${String(opened.slides.length)}`}
            </span>
            <IconButton
              icon="chevron"
              label="Next slide"
              size="compact"
              disabled={page + 1 >= opened.slides.length}
              onPress={() => select(page + 1)}
            />
          </div>
          <OfficePages
            pages={opened.slides}
            paint={opened.paint}
            kind="slide"
            scrollRef={scroll}
            onPageChange={setPage}
            onError={onError}
            overlay={(index) => (
              <>
                {opened.slides[index]?.hidden ? (
                  <div {...stylex.props(s.hiddenMask)} />
                ) : null}
                {failed[index] ? (
                  <p role="status" {...stylex.props(s.failedOverlay)}>
                    This slide could not be drawn.
                  </p>
                ) : null}
              </>
            )}
            footer={(index) => {
              const slide = opened.slides[index]
              return slide?.notes || slide?.hidden ? (
                <div {...stylex.props(s.slideFooter)}>
                  {slide.hidden ? (
                    <p {...stylex.props(s.slideNote)}>Hidden slide</p>
                  ) : null}
                  {slide.notes ? (
                    <p
                      role="note"
                      aria-label="Speaker notes"
                      {...stylex.props(s.slideNote)}
                    >
                      {slide.notes}
                    </p>
                  ) : null}
                </div>
              ) : null
            }}
          />
        </>
      )}
    </div>
  )
}
