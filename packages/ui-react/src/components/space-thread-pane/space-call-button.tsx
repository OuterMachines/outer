import { Icon } from "#components/icon/icon"
import { Avatar } from "#components/avatar/avatar"
import { DictationWaveform } from "#components/composer/dictation-waveform"
import { styles as s } from "#components/space-thread-pane/space-thread-pane.stylex"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import * as stylex from "@stylexjs/stylex"
import { Clock, Effect, Fiber } from "effect"
import { useCallback, useRef, useState } from "react"

export type SpaceCallState =
  | { readonly status: "calling"; readonly muted: boolean }
  | {
      readonly status: "connected"
      readonly muted: boolean
      readonly connectedAt: number
    }

function CallDuration({ connectedAt }: { readonly connectedAt: number }) {
  const [seconds, setSeconds] = useState(0)
  const bindClock = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return undefined
      const fiber = Effect.runFork(
        Effect.forever(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            setSeconds(Math.max(0, Math.floor((now - connectedAt) / 1000)))
            yield* Effect.sleep("1 second")
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [connectedAt],
  )
  const minutes = Math.floor(seconds / 60)
  const duration = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
  return (
    <span
      ref={bindClock}
      {...stylex.props(s.callStatus)}
      aria-label={`Call duration ${duration}`}
    >
      {duration}
    </span>
  )
}

const fadeInCallButton = (element: HTMLButtonElement | null) => {
  if (
    element === null ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return undefined
  const animation = element.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: 200,
    easing: "ease-out",
  })
  return () => animation.cancel()
}

function CallErrorBox({
  message,
  onClose,
}: {
  readonly message: string
  readonly onClose: () => void
}) {
  return (
    <div {...stylex.props(s.callErrorBox)} role="alert">
      <span {...stylex.props(s.callErrorText)}>{message}</span>
      <button
        {...stylex.props(s.callErrorClose)}
        type="button"
        aria-label="Dismiss"
        onClick={onClose}
      >
        <Icon name="close" size={14} tone="inherit" />
      </button>
    </div>
  )
}

export function SpaceCallButton({
  name,
  avatar,
  call,
  appear = false,
  pending = false,
  error,
  readLevels,
  onOperation,
  onPress,
}: {
  readonly name: string
  readonly avatar?: string
  readonly call?: SpaceCallState
  readonly readLevels?: () => ReadonlyArray<number>
  readonly appear?: boolean
  readonly pending?: boolean
  readonly error?: string
  readonly onOperation?: (
    operation: "start" | "toggle-mute" | "hang-up",
  ) => void
  readonly onPress?: () => void
}) {
  const [closed, setClosed] = useState(false)
  const pressArea = useRef<HTMLButtonElement>(null)
  const pressedFirst = useRef(false)
  const shownError = closed || pending ? undefined : error
  const errorBox =
    shownError === undefined ? null : (
      <CallErrorBox message={shownError} onClose={() => setClosed(true)} />
    )
  return call === undefined ? (
    <span {...stylex.props(s.callButtonAnchor)}>
      <Tooltip content={`Call ${name}`}>
        <button
          ref={appear ? fadeInCallButton : undefined}
          {...stylex.props(s.callButton)}
          type="button"
          aria-label={`Call ${name}`}
          disabled={pending || onOperation === undefined}
          onClick={() => {
            setClosed(false)
            onOperation?.("start")
          }}
        >
          <Icon name="phone" size={20} tone="inherit" />
        </button>
      </Tooltip>
      {errorBox}
    </span>
  ) : (
    <section
      {...stylex.props(s.callCard, s.callErrorAnchor)}
      aria-label={`Voice call with ${name}`}
      onClickCapture={(event) => {
        if (event.detail <= 1)
          pressedFirst.current = event.target === pressArea.current
        else if (pressedFirst.current) event.stopPropagation()
      }}
    >
      {onPress === undefined ? null : (
        <button
          ref={pressArea}
          {...stylex.props(s.callPressArea)}
          type="button"
          aria-label="Toggle Space panel"
          onClick={onPress}
        />
      )}
      <div {...stylex.props(s.callIdentity)}>
        <div {...stylex.props(s.callAvatar)}>
          <Avatar name={name} src={avatar} size="message" decorative />
        </div>
        <div {...stylex.props(s.callDetails)}>
          <span {...stylex.props(s.callName)}>{name}</span>
          {call.status === "connected" ? (
            <CallDuration
              key={call.connectedAt}
              connectedAt={call.connectedAt}
            />
          ) : (
            <span {...stylex.props(s.callStatus)} role="status">
              Calling…
            </span>
          )}
        </div>
      </div>
      {readLevels === undefined ? null : (
        <span {...stylex.props(s.callWaveform)}>
          <DictationWaveform readLevels={readLevels} bars={20} />
        </span>
      )}
      <div {...stylex.props(s.callControls)}>
        <Tooltip content={call.muted ? "Unmute microphone" : "Mute microphone"}>
          <button
            {...stylex.props(s.callControl, call.muted && s.callControlActive)}
            type="button"
            aria-label={call.muted ? "Unmute microphone" : "Mute microphone"}
            aria-pressed={call.muted}
            disabled={pending}
            onClick={() => {
              setClosed(false)
              onOperation?.("toggle-mute")
            }}
          >
            <Icon
              name={call.muted ? "microphone-off" : "microphone"}
              size={16}
              tone="inherit"
            />
          </button>
        </Tooltip>
        <Tooltip content="End call">
          <button
            {...stylex.props(s.callControl, s.hangUpControl)}
            type="button"
            aria-label="End call"
            onClick={() => onOperation?.("hang-up")}
          >
            <Icon name="phone-end" size={16} tone="inherit" />
          </button>
        </Tooltip>
      </div>
      {errorBox}
    </section>
  )
}
