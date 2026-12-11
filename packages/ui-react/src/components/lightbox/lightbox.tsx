import { styles as s0 } from "#components/lightbox/lightbox.stylex"
import {
  startLightboxMotion,
  type LightboxMotion,
} from "#components/lightbox/lightbox-motion"
import * as stylex from "@stylexjs/stylex"
import { Effect } from "effect"
import { createPortal } from "react-dom"
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react"
import { Icon } from "#components/icon/icon"

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const ZOOM_STEP = 0.25
const clampZoom = (value: number): number =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
const mediaTime = (value: number) => {
  const seconds = Math.floor(Number.isFinite(value) ? Math.max(0, value) : 0)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export interface LightboxMedia {
  readonly src: string
  readonly alt: string
  readonly label?: string
  readonly kind?: "image" | "video"
  readonly poster?: string
}

function VideoPlayer({
  src,
  poster,
  label,
  navigation,
  onBackdrop,
}: {
  readonly src: string
  readonly poster?: string
  readonly label: string
  readonly navigation: ReactNode
  readonly onBackdrop: (event: MouseEvent<HTMLDivElement>) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [paused, setPaused] = useState(true)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [dimensions, setDimensions] = useState<{
    readonly width: number
    readonly height: number
  }>()
  const [error, setError] = useState<string>()
  const playAttempt = useRef(0)
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    video.current = element
    if (element === null) {
      playAttempt.current += 1
      return
    }
    if (element.error !== null)
      setError("This video can't be played. Try downloading it instead.")
  }, [])
  const togglePlayback = () => {
    const element = video.current
    if (!element) return
    if (!element.paused) {
      playAttempt.current += 1
      element.pause()
      return
    }
    setError(undefined)
    const attempt = (playAttempt.current += 1)
    void Effect.runPromise(
      Effect.tryPromise(() => element.play()).pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            if (playAttempt.current !== attempt) return
            const inner = cause.cause
            if (inner instanceof DOMException && inner.name === "AbortError")
              return
            setError("This video can't be played. Try downloading it instead.")
          }),
        ),
      ),
    )
  }
  return (
    <>
      <div
        {...stylex.props(s0.stage)}
        data-outer-lightbox-stage=""
        onMouseDown={onBackdrop}
      >
        <video
          ref={attachVideo}
          {...stylex.props(s0.image, !dimensions && s0.videoPending)}
          src={src}
          poster={poster}
          data-outer-media-kind="video"
          data-outer-media-name={label}
          data-outer-media-src={src}
          width={dimensions?.width}
          height={dimensions?.height}
          autoPlay
          playsInline
          preload="metadata"
          aria-label={label}
          onClick={togglePlayback}
          onLoadedMetadata={(event) => {
            const element = event.currentTarget
            if (element.videoWidth > 0 && element.videoHeight > 0)
              setDimensions({
                width: element.videoWidth,
                height: element.videoHeight,
              })
            else
              setError(
                "This video can't be played. Try downloading it instead.",
              )
            setDuration(
              Number.isFinite(element.duration) ? element.duration : 0,
            )
          }}
          onDurationChange={(event) =>
            setDuration(
              Number.isFinite(event.currentTarget.duration)
                ? event.currentTarget.duration
                : 0,
            )
          }
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onEnded={() => setPaused(true)}
          onError={() =>
            setError("This video can't be played. Try downloading it instead.")
          }
        />
        {error ? (
          <p {...stylex.props(s0.playbackError)} role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div
        {...stylex.props(s0.zoomChip, s0.videoControls)}
        data-outer-lightbox-chrome=""
      >
        {navigation}
        <button
          {...stylex.props(s0.chrome, s0.inset)}
          type="button"
          aria-label={paused ? "Play video" : "Pause video"}
          onClick={togglePlayback}
          disabled={error !== undefined}
        >
          <span
            {...stylex.props(paused ? s0.playSymbol : s0.pauseSymbol)}
            aria-hidden="true"
          />
        </button>

        <span {...stylex.props(s0.time)}>{mediaTime(time)}</span>
        <input
          {...stylex.props(s0.seek)}
          aria-label="Seek video"
          aria-valuetext={`${mediaTime(time)} of ${mediaTime(duration)}`}
          type="range"
          min={0}
          max={duration || 1}
          step={0.01}
          value={Math.min(time, duration || 1)}
          disabled={duration === 0 || error !== undefined}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber
            if (video.current) video.current.currentTime = next
            setTime(next)
          }}
        />
        <span {...stylex.props(s0.time)}>{mediaTime(duration)}</span>
      </div>
    </>
  )
}

export function Lightbox({
  src,
  alt,
  label,
  kind = "image",
  poster,
  onClose,
  onSave,
  gallery,
  initialIndex,
  origin,
}: LightboxMedia & {
  readonly origin?: HTMLElement
  readonly onClose: () => void
  readonly onSave?: (src: string, name?: string) => void
  readonly initialIndex?: number
  readonly gallery?: ReadonlyArray<LightboxMedia>
}) {
  const [zoom, setZoom] = useState(1)
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      initialIndex ?? gallery?.findIndex((image) => image.src === src) ?? 0,
    ),
  )
  const current = gallery?.[index] ?? { src, alt, label, kind, poster }
  const isVideo = current.kind === "video"
  const [openedSrc] = useState(current.src)
  const motion = useRef<LightboxMotion>(undefined)
  const move = (direction: number) => {
    if (motion.current?.isClosing()) return
    const next = Math.max(
      0,
      Math.min((gallery?.length ?? 1) - 1, index + direction),
    )
    setIndex(next)
    setZoom(1)
    motion.current?.show(gallery?.[next]?.src ?? current.src)
  }
  const close = () => {
    if (motion.current) motion.current.close(current.src, onClose)
    else onClose()
  }
  const attachScrim = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      const previous =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      element.focus()
      const started = startLightboxMotion({
        scrim: element,
        origin,
        src: openedSrc,
      })
      motion.current = started
      return () => {
        motion.current = undefined
        started.release()
        previous?.focus()
      }
    },
    [origin, openedSrc],
  )
  const closeFromScrim = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) close()
  }
  const closeFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), a[href]",
        ),
      )
      const first = items[0]
      const last = items[items.length - 1]
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === event.currentTarget)
      ) {
        event.preventDefault()
        last?.focus()
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === event.currentTarget)
      ) {
        event.preventDefault()
        first?.focus()
      }
      return
    }
    if (event.target instanceof HTMLInputElement && event.key !== "Escape")
      return
    if (gallery && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault()
      event.stopPropagation()
      move(event.key === "ArrowLeft" ? -1 : 1)
      return
    }
    if (event.key !== "Escape") return
    event.stopPropagation()
    close()
  }
  const navigation =
    gallery && gallery.length > 1 ? (
      <>
        <button
          {...stylex.props(s0.chrome, s0.inset)}
          type="button"
          aria-label="Previous attachment"
          disabled={index === 0}
          onClick={() => move(-1)}
        >
          ←
        </button>
        <span {...stylex.props(s0.zoomLabel)} aria-live="polite">
          {index + 1} / {gallery.length}
        </span>
        <button
          {...stylex.props(s0.chrome, s0.inset)}
          type="button"
          aria-label="Next attachment"
          disabled={index === gallery.length - 1}
          onClick={() => move(1)}
        >
          →
        </button>
      </>
    ) : null
  return createPortal(
    <div
      {...stylex.props(s0.scrim)}
      ref={attachScrim}
      role="dialog"
      aria-modal="true"
      aria-label={
        isVideo ? "Video gallery" : gallery ? "Image gallery" : (label ?? alt)
      }
      tabIndex={-1}
      onKeyDown={closeFromKeyboard}
      onMouseDown={closeFromScrim}
    >
      <div {...stylex.props(s0.backdrop)} data-outer-lightbox-backdrop="" />
      {isVideo ? (
        <VideoPlayer
          key={current.src}
          src={current.src}
          poster={current.poster}
          label={current.alt}
          navigation={navigation}
          onBackdrop={closeFromScrim}
        />
      ) : (
        <div
          {...stylex.props(s0.stage)}
          data-outer-lightbox-stage=""
          onMouseDown={closeFromScrim}
        >
          <img
            {...stylex.props(s0.image, s0.zoomed(zoom))}
            src={current.src}
            alt={current.alt}
            data-outer-media-kind="image"
            data-outer-media-name={current.label ?? current.alt}
            data-outer-media-src={current.src}
            draggable={false}
          />
        </div>
      )}
      <div {...stylex.props(s0.actions)} data-outer-lightbox-chrome="">
        {onSave ? (
          <button
            {...stylex.props(s0.chrome)}
            type="button"
            aria-label={isVideo ? "Download video" : "Save image"}
            onClick={() => onSave(current.src, current.label)}
          >
            <Icon name="download" size={16} tone="inherit" />
          </button>
        ) : null}
        <button
          {...stylex.props(s0.chrome)}
          type="button"
          aria-label="Close"
          onClick={close}
        >
          <Icon name="close" size={16} tone="inherit" />
        </button>
      </div>
      {!isVideo ? (
        <div {...stylex.props(s0.zoomChip)} data-outer-lightbox-chrome="">
          {navigation}
          <button
            {...stylex.props(s0.chrome, s0.inset)}
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom((value) => clampZoom(value - ZOOM_STEP))}
          >
            <Icon name="minus" size={16} tone="inherit" />
          </button>
          <span {...stylex.props(s0.zoomLabel, s0.zoomValue)}>
            {`${Math.round(zoom * 100)}%`}
          </span>
          <button
            {...stylex.props(s0.chrome, s0.inset)}
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom((value) => clampZoom(value + ZOOM_STEP))}
          >
            <Icon name="plus" size={16} tone="inherit" />
          </button>
        </div>
      ) : null}
    </div>,
    document.body,
  )
}
