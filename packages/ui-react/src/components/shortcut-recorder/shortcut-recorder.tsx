import { styles as s0 } from "#components/shortcut-recorder/shortcut-recorder.stylex"
import * as stylex from "@stylexjs/stylex"
import { type KeyboardEvent, useState } from "react"
import { IconButton } from "#components/icon-button/icon-button"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import { Text } from "#components/text/text"

export interface ShortcutRecorderChord {
  readonly code: string
  readonly alt: boolean
  readonly control: boolean
  readonly meta: boolean
  readonly shift: boolean
}

export interface ShortcutRecorderBinding {
  readonly label: string
  readonly aria: string
}

type RecordingSlot = { readonly slot: number | undefined }

const modifierCode = /^(Meta|Control|Alt|Shift|OS|Fn|CapsLock)(Left|Right)?$/

const focusRecorder = (element: HTMLInputElement | null) => {
  element?.focus()
}

export function ShortcutRecorder({
  label,
  bindings,
  disabled = false,
  onRecord,
  onRemove,
}: {
  readonly label: string
  readonly bindings: ReadonlyArray<ShortcutRecorderBinding>
  readonly disabled?: boolean
  readonly onRecord: (
    slot: number | undefined,
    chord: ShortcutRecorderChord,
  ) => string | undefined
  readonly onRemove: (slot: number) => void
}) {
  const [recording, setRecording] = useState<RecordingSlot>()
  const [rejection, setRejection] = useState<string>()
  const start = (slot: number | undefined) => {
    setRejection(undefined)
    setRecording({ slot })
  }
  const stop = () => {
    setRejection(undefined)
    setRecording(undefined)
  }
  const record = (slot: number | undefined) => (event: KeyboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || modifierCode.test(event.code)) return
    const modified = event.altKey || event.ctrlKey || event.metaKey
    if (event.code === "Escape" && !modified && !event.shiftKey) {
      stop()
      return
    }
    const rejected = onRecord(slot, {
      code: event.code,
      alt: event.altKey,
      control: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    })
    if (rejected === undefined) stop()
    else setRejection(rejected)
  }
  const recorder = (slot: number | undefined) => (
    <input
      {...stylex.props(s0.recorder, rejection !== undefined && s0.rejected)}
      ref={focusRecorder}
      readOnly
      data-keyboard-shortcut-recorder=""
      aria-label={`Press a new shortcut for ${label}`}
      value={rejection ?? "Press a shortcut"}
      onKeyDown={record(slot)}
      onBlur={stop}
    />
  )
  return (
    <span {...stylex.props(s0.bindings)}>
      {bindings.map((binding, slot) =>
        recording?.slot === slot ? (
          <span key={binding.aria} {...stylex.props(s0.binding)}>
            {recorder(slot)}
          </span>
        ) : (
          <span key={binding.aria} {...stylex.props(s0.binding)}>
            <ShortcutHint keys={binding.label} />
            <IconButton
              icon="edit"
              size="compact"
              label={`Change ${binding.label} for ${label}`}
              disabled={disabled}
              onPress={() => start(slot)}
            />
            <IconButton
              icon="trash"
              size="compact"
              label={`Remove ${binding.label} from ${label}`}
              disabled={disabled}
              onPress={() => onRemove(slot)}
            />
          </span>
        ),
      )}
      {bindings.length > 0 ? null : recording === undefined ? (
        <span {...stylex.props(s0.binding)}>
          <span {...stylex.props(s0.unassigned)}>
            <Text size="tiny" tone="muted">
              Unassigned
            </Text>
          </span>
          <IconButton
            icon="edit"
            size="compact"
            label={`Set a shortcut for ${label}`}
            disabled={disabled}
            onPress={() => start(undefined)}
          />
        </span>
      ) : (
        <span {...stylex.props(s0.binding)}>{recorder(undefined)}</span>
      )}
    </span>
  )
}
