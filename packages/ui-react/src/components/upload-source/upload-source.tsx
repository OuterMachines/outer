import * as stylex from "@stylexjs/stylex"
import { useRef, useState } from "react"
import { ProgressBar } from "#components/progress-bar/progress-bar"
import { styles } from "#components/upload-source/upload-source.stylex"

export type UploadSourceState =
  | { readonly kind: "empty" }
  | { readonly kind: "reading" }
  | {
      readonly kind: "chosen"
      readonly summary: string
      readonly detail?: string | undefined
    }
  | {
      readonly kind: "sending"
      readonly summary: string
      readonly detail?: string | undefined
      readonly percent: number
    }

const hasFiles = (transfer: DataTransfer | null) =>
  transfer !== null && Array.from(transfer.types).includes("Files")

export function UploadSource({
  label,
  state,
  folders,
  disabled,
  onFiles,
  onDrop,
  onStop,
}: {
  readonly label: string
  readonly state: UploadSourceState
  readonly folders: boolean
  readonly disabled: boolean
  readonly onFiles: (files: ReadonlyArray<File>) => void
  readonly onDrop: (transfer: DataTransfer) => void
  readonly onStop: () => void
}) {
  const folderPicker = useRef<HTMLInputElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const sending = state.kind === "sending"
  const idle = disabled || sending || state.kind === "reading"
  const picked = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = ""
    if (files.length > 0) onFiles(files)
  }
  return (
    <div
      role="group"
      aria-label={label}
      aria-busy={state.kind === "reading" || sending || undefined}
      {...stylex.props(styles.zone, dragging && styles.dragging)}
      onDragOver={(event) => {
        if (idle || !hasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "copy"
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        setDragging(false)
        if (idle || !hasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        onDrop(event.dataTransfer)
      }}
    >
      <span {...stylex.props(styles.summary)}>
        {state.kind === "empty"
          ? folders
            ? "Choose a folder or files, or drop them here."
            : "Choose files from this device."
          : state.kind === "reading"
            ? "Reading what you chose…"
            : state.summary}
      </span>
      {state.kind === "sending" ? (
        <ProgressBar value={state.percent} label={label} width={180} />
      ) : null}
      {(state.kind === "chosen" || state.kind === "sending") &&
      state.detail !== undefined ? (
        <span {...stylex.props(styles.detail)}>{state.detail}</span>
      ) : null}
      <span {...stylex.props(styles.actions)}>
        {sending ? (
          <button
            type="button"
            onClick={onStop}
            {...stylex.props(styles.action)}
          >
            Stop
          </button>
        ) : (
          <>
            {folders ? (
              <button
                type="button"
                disabled={idle}
                onClick={() => folderPicker.current?.click()}
                {...stylex.props(styles.action)}
              >
                Choose folder…
              </button>
            ) : null}
            <button
              type="button"
              disabled={idle}
              onClick={() => filePicker.current?.click()}
              {...stylex.props(styles.action)}
            >
              Choose files…
            </button>
          </>
        )}
      </span>
      <input
        ref={folderPicker}
        type="file"
        hidden
        multiple
        aria-label={`${label}: folder`}
        {...{ webkitdirectory: "" }}
        onChange={(event) => picked(event.currentTarget)}
      />
      <input
        ref={filePicker}
        type="file"
        hidden
        multiple
        aria-label={`${label}: files`}
        onChange={(event) => picked(event.currentTarget)}
      />
    </div>
  )
}
