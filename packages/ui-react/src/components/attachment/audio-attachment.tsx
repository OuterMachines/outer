import { useCallback, useRef, useState } from "react"
import { Effect } from "effect"
import * as stylex from "@stylexjs/stylex"
import { styles as s } from "#components/attachment/audio-attachment.stylex"
import { messageForegroundColor } from "@outer/design-contract"
import { observeIntersection } from "#internal/observe-intersection"
import type { AttachmentPresentation } from "#components/attachment/attachment"

const AUDIO_PRELOAD_MARGIN = "300px 0px"

const audioTime = (seconds: number, elapsed = false) => {
  const value = elapsed
    ? Math.floor(Math.max(0, seconds))
    : Math.ceil(Math.max(0, seconds))
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`
}

export function AudioAttachment({
  audio,
  name,
  accentColor,
  outgoingColor,
}: {
  readonly audio: NonNullable<AttachmentPresentation["audio"]>
  readonly name: string
  readonly accentColor?: string
  readonly outgoingColor?: string
}) {
  const player = useRef<HTMLAudioElement>(null)
  const waveformElement = useRef<HTMLDivElement>(null)
  const animationFrame = useRef<number | undefined>(undefined)
  const stopProgress = useCallback(() => {
    if (animationFrame.current !== undefined)
      cancelAnimationFrame(animationFrame.current)
    animationFrame.current = undefined
  }, [])
  const paintProgress = useCallback((element: HTMLAudioElement) => {
    const progress =
      Number.isFinite(element.duration) && element.duration > 0
        ? Math.max(0, Math.min(1, element.currentTime / element.duration))
        : 0
    waveformElement.current?.style.setProperty(
      "--audio-progress",
      `${progress * 100}%`,
    )
  }, [])
  const startProgress = useCallback(
    (element: HTMLAudioElement) => {
      stopProgress()
      const frame = () => {
        paintProgress(element)
        animationFrame.current =
          !element.paused && !element.ended
            ? requestAnimationFrame(frame)
            : undefined
      }
      frame()
    },
    [paintProgress, stopProgress],
  )
  const [preloadMetadata, setPreloadMetadata] = useState(false)
  const bindContainer = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null || preloadMetadata) return undefined
      return observeIntersection(
        element,
        (entry) => {
          if (entry.isIntersecting) setPreloadMetadata(true)
        },
        { rootMargin: AUDIO_PRELOAD_MARGIN },
      )
    },
    [preloadMetadata],
  )
  const bindPlayer = useCallback(
    (element: HTMLAudioElement | null) => {
      player.current = element
      if (!element) return undefined
      return () => {
        stopProgress()
        playAttempt.current += 1
        player.current = null
      }
    },
    [stopProgress],
  )
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(audio.durationSeconds ?? 0)
  const [error, setError] = useState(false)
  const [started, setStarted] = useState(false)
  const playAttempt = useRef(0)
  const waveform = audio.waveform ?? Array.from({ length: 48 }, () => 0.12)
  const toggle = () => {
    const element = player.current
    if (!element) return
    if (!element.paused) {
      playAttempt.current += 1
      element.pause()
      return
    }
    setError(false)
    if (element.ended) element.currentTime = 0
    const attempt = (playAttempt.current += 1)
    void Effect.runPromise(
      Effect.tryPromise(() => element.play()).pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            if (playAttempt.current !== attempt) return
            const inner = cause.cause
            if (inner instanceof DOMException && inner.name === "AbortError")
              return
            setError(true)
          }),
        ),
      ),
    )
  }
  return (
    <div
      ref={bindContainer}
      {...stylex.props(s.container)}
      aria-label={`Audio message: ${name}`}
    >
      <div
        {...stylex.props(
          s.bubble,
          outgoingColor !== undefined && s.outgoing(outgoingColor),
          outgoingColor !== undefined &&
            s.foreground(messageForegroundColor(outgoingColor)),
        )}
      >
        <audio
          ref={bindPlayer}
          src={audio.src}
          preload={preloadMetadata ? "metadata" : "none"}
          data-message-audio
          onLoadedMetadata={(event) => {
            const next = event.currentTarget.duration
            if (Number.isFinite(next)) setDuration(next)
          }}
          onPlay={(event) => {
            for (const other of event.currentTarget.ownerDocument.querySelectorAll<HTMLAudioElement>(
              "audio[data-message-audio]",
            ))
              if (other !== event.currentTarget) other.pause()
            startProgress(event.currentTarget)
            setPlaying(true)
            setStarted(true)
          }}
          onPause={(event) => {
            stopProgress()
            paintProgress(event.currentTarget)
            setPlaying(false)
          }}
          onSeeking={(event) => paintProgress(event.currentTarget)}
          onSeeked={(event) => paintProgress(event.currentTarget)}
          onEnded={() => {
            stopProgress()
            setPlaying(false)
            setStarted(false)
            setTime(0)
          }}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onError={() => {
            stopProgress()
            setPlaying(false)
            setError(true)
          }}
        />
        <button
          type="button"
          {...stylex.props(
            s.control,
            accentColor !== undefined && s.accent(accentColor),
            outgoingColor !== undefined && s.outgoingControl,
            s.foreground(messageForegroundColor(outgoingColor ?? accentColor)),
          )}
          onClick={toggle}
          aria-label={`${playing ? "Pause" : "Play"} ${name}`}
        >
          {playing ? (
            <span {...stylex.props(s.pause)} aria-hidden="true">
              <span />
              <span />
            </span>
          ) : (
            <span {...stylex.props(s.play)} aria-hidden="true" />
          )}
        </button>
        <div {...stylex.props(s.waveform)}>
          <div
            ref={waveformElement}
            {...stylex.props(s.bars, started && s.progressing)}
            aria-hidden="true"
          >
            {waveform.map((value, index) => (
              <span
                key={index}
                {...stylex.props(s.bar(Math.max(2, value * 20)))}
              />
            ))}
          </div>
          <input
            {...stylex.props(s.seek)}
            type="range"
            min={0}
            max={duration || 1}
            step={0.01}
            value={time}
            disabled={duration <= 0 || error}
            aria-label={`Seek ${name}`}
            aria-valuetext={`${audioTime(time)} of ${audioTime(duration)}`}
            onChange={(event) => {
              const next = Number(event.currentTarget.value)
              if (player.current) {
                player.current.currentTime = next
                paintProgress(player.current)
                setTime(next)
                setStarted(true)
              }
            }}
          />
        </div>
        <span {...stylex.props(s.time)}>
          {audioTime(started ? time : duration, started)}
        </span>
      </div>
      {error ? (
        <span role="alert" {...stylex.props(s.error)}>
          Unable to play this recording. Try again.
        </span>
      ) : null}
    </div>
  )
}
