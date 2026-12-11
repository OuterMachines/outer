import { styles as menu } from "#internal/presentation/menu.stylex"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { PopupMenu } from "#components/popup-menu/popup-menu"
import { DictationWaveform } from "#components/composer/dictation-waveform"
import { styles as s0 } from "#components/composer/composer.stylex"
import { styles as skeleton } from "#components/space-thread-pane/space-thread-skeleton.stylex"
import * as stylex from "@stylexjs/stylex"
import { messageForegroundColor } from "@outer/design-contract"
import {
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useMessageSendAnimation } from "#components/composer/message-send-animation"
import { FileDropContext } from "#components/composer/file-drop-context"
import { IconButton } from "#components/icon-button/icon-button"
import { Icon } from "#components/icon/icon"
import type { UiIconName } from "#icons/types"
import { RecordingDuration } from "#components/composer/recording-duration"
import { styles as s1 } from "#internal/presentation/primitives.stylex"

const lowContrastAccent = (color: string) => {
  if (!/^#[0-9a-f]{6}$/iu.test(color)) return false
  const channel = (offset: number) => {
    const value = Number.parseInt(color.slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance < 0.05 || luminance > 0.75
}

export interface ComposerProps {
  readonly label: string
  readonly placeholder?: string
  /**
   * The owner's copy of the draft. It may echo back asynchronously, so the
   * field keeps its own draft while typing and adopts this only when it
   * changes from outside, such as a send clearing it.
   */
  readonly value: string
  readonly onValueChange: (value: string) => void
  /** Receives the draft as typed, which may be ahead of `value`. */
  readonly onSubmit: (value: string) => void
  readonly onAttach: () => void
  readonly onCurrentLocation?: () => void
  readonly locationPending?: boolean
  readonly locationFailed?: boolean
  readonly hasAttachments?: boolean
  readonly filesSupported?: boolean
  readonly onVoice?: (() => void) | undefined
  readonly onVoiceMount?: () => () => void
  readonly recording?: {
    readonly phase: "starting" | "recording" | "stopping"
    readonly readLevels: () => ReadonlyArray<number>
    readonly onStop: () => void
    readonly onSend?: (send: (draft: string) => void) => void
    readonly onCancel?: () => void
  }
  readonly disabled?: boolean
  readonly pending?: boolean
  readonly senderColor?: string
  readonly clearOnSubmit?: boolean
  readonly error?: string
  readonly touch?: boolean
  readonly attachments?: ReactNode
  /** Focus the field when the composer mounts, so a Space opens ready to type. */
  readonly autoFocus?: boolean
  readonly mentions?: ReadonlyArray<ComposerMention>
  readonly mentionsLoading?: boolean
  readonly mentionsQuery?: string
  readonly onMentionQuery?: (query: string | undefined) => void
  readonly call?: ComposerCall
}

export interface ComposerCall {
  readonly label: string
  readonly pending?: boolean
  readonly onStart: () => void
}

export interface ComposerMention {
  readonly id: string
  readonly label: string
  readonly detail?: string
  readonly group?: string
  readonly icon?: UiIconName
  readonly reference: string
}

const MENTION_GROUP_LIMIT = 6
const MENTION_QUERY_LIMIT = 80

const mentionQueryAt = (draft: string, caret: number) => {
  const start = draft.lastIndexOf("@", caret - 1)
  if (start < 0) return undefined
  if (start > 0 && !/\s/.test(draft.charAt(start - 1))) return undefined
  const query = draft.slice(start + 1, caret)
  if (query.includes("\n") || query.length > MENTION_QUERY_LIMIT)
    return undefined
  return { start, query }
}

const matchingMentions = (
  mentions: ReadonlyArray<ComposerMention>,
  query: string,
) => {
  const needle = query.trimStart().toLocaleLowerCase()
  const ranked = mentions.flatMap((mention) => {
    const label = mention.label.toLocaleLowerCase()
    const at = label.indexOf(needle)
    if (at < 0) return []
    return [{ mention, rank: label === needle ? 0 : at === 0 ? 1 : 2 }]
  })
  const groups = [
    ...new Set(
      [...ranked.filter((entry) => entry.rank === 0), ...ranked].map(
        (entry) => entry.mention.group,
      ),
    ),
  ]
  return groups.flatMap((group) =>
    ranked
      .filter((entry) => entry.mention.group === group)
      .toSorted((left, right) => left.rank - right.rank)
      .slice(0, MENTION_GROUP_LIMIT)
      .map((entry) => entry.mention),
  )
}

const escapePattern = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const mentionPatternSources = new WeakMap<
  ReadonlyArray<ComposerMention>,
  string
>()

const mentionPattern = (mentions: ReadonlyArray<ComposerMention>) => {
  let source = mentionPatternSources.get(mentions)
  if (source === undefined) {
    const labels = mentions
      .map((mention) => mention.label)
      .toSorted((left, right) => right.length - left.length)
      .map(escapePattern)
    source = `(?<=^|\\s)@(${labels.join("|")})(?![\\p{L}\\p{N}_])`
    mentionPatternSources.set(mentions, source)
  }
  return new RegExp(source, "gu")
}

const mentionRanges = (
  draft: string,
  mentions: ReadonlyArray<ComposerMention>,
) =>
  mentions.length === 0 || !draft.includes("@")
    ? []
    : [...draft.matchAll(mentionPattern(mentions))].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
      }))

const mentionSegments = (
  draft: string,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
) => {
  const segments: Array<{
    readonly text: string
    readonly mention: boolean
    readonly at: number
  }> = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor)
      segments.push({
        text: draft.slice(cursor, range.start),
        mention: false,
        at: cursor,
      })
    segments.push({
      text: draft.slice(range.start, range.end),
      mention: true,
      at: range.start,
    })
    cursor = range.end
  }
  segments.push({ text: `${draft.slice(cursor)} `, mention: false, at: cursor })
  return segments
}

const characterLeft = (root: HTMLElement, offset: number) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let before = 0
  while (walker.nextNode() !== null) {
    const length = walker.currentNode.textContent?.length ?? 0
    if (offset < before + length) {
      const range = document.createRange()
      range.setStart(walker.currentNode, offset - before)
      range.setEnd(walker.currentNode, offset - before + 1)
      return range.getBoundingClientRect().left
    }
    before += length
  }
  return undefined
}

const followMentionStart = (
  popup: HTMLElement,
  composer: HTMLElement,
  mirror: HTMLElement,
  start: number,
) => {
  const align = () => {
    const at = characterLeft(mirror, start)
    if (at === undefined) return
    const box = composer.getBoundingClientRect()
    const furthest = box.width - popup.getBoundingClientRect().width
    popup.style.left = `${Math.max(0, Math.min(at - box.left, furthest))}px`
  }
  align()
  const observer = new ResizeObserver(align)
  observer.observe(composer)
  observer.observe(mirror)
  return () => observer.disconnect()
}

export const resolveComposerMentions = (
  draft: string,
  mentions: ReadonlyArray<ComposerMention>,
) => {
  if (mentions.length === 0 || !draft.includes("@")) return draft
  const references = new Map(
    mentions.map((mention) => [mention.label, mention.reference]),
  )
  return draft.replace(
    mentionPattern(mentions),
    (match, label: string) => references.get(label) ?? match,
  )
}

export function Composer({
  label,
  placeholder = "Send a message",
  value,
  onValueChange,
  onSubmit,
  onAttach,
  onCurrentLocation,
  locationPending = false,
  locationFailed = false,
  hasAttachments = false,
  filesSupported = true,
  onVoice,
  onVoiceMount,
  recording,
  disabled = false,
  pending = false,
  senderColor = "#fe49ac",
  clearOnSubmit = false,
  error,
  touch = false,
  attachments,
  autoFocus = false,
  mentions = [],
  mentionsLoading = false,
  mentionsQuery,
  onMentionQuery,
  call,
}: ComposerProps) {
  const errorId = useId()
  const mentionListId = useId()
  const sendAnimation = useMessageSendAnimation()
  const composer = useRef<HTMLFormElement>(null)
  const bindComposer = useCallback(
    (element: HTMLFormElement | null) => {
      composer.current = element
      if (!element) return undefined
      return onVoiceMount?.()
    },
    [onVoiceMount],
  )
  const [shownAttachments, setShownAttachments] = useState(attachments)
  if (attachments !== undefined && attachments !== shownAttachments)
    setShownAttachments(attachments)
  const attachmentsOpen = attachments !== undefined
  const fileDropLabel = useContext(FileDropContext)
  const fileDragging = fileDropLabel !== undefined
  // `reported` holds values sent to the owner that it has not echoed yet,
  // oldest first; `seen` is the owner's value as last reconciled, so an
  // unchanged prop is never mistaken for an outside change.
  const [field, setField] = useState<{
    readonly draft: string
    readonly reported: ReadonlyArray<string>
    readonly seen: string
  }>({ draft: value, reported: [], seen: value })
  let draft = field.draft
  if (value !== field.seen) {
    if (field.reported.length > 0 && value === field.reported.at(-1)) {
      // The owner has caught up with the latest keystroke.
      setField({ draft: field.draft, reported: [], seen: value })
    } else if (field.reported.includes(value)) {
      // A late echo of an earlier keystroke: the field is already ahead.
      setField({ ...field, seen: value })
    } else {
      // Not an echo of anything typed here: an outside change wins. Reported
      // values stay on file so late echoes of them are still recognised.
      draft = value
      setField({ draft: value, reported: field.reported, seen: value })
    }
  }
  const [expanded, setExpanded] = useState(false)
  if (draft.length === 0 && expanded) setExpanded(false)
  const changeDraft = (next: string) => {
    setField((current) => ({
      ...current,
      draft: next,
      reported: [...current.reported.slice(-63), next],
    }))
    onValueChange(next)
  }
  const textarea = useRef<HTMLTextAreaElement | null>(null)
  const [caret, setCaret] = useState<number | undefined>(undefined)
  const [dismissedMention, setDismissedMention] = useState<number | undefined>(
    undefined,
  )
  const [highlight, setHighlight] = useState({ key: "", index: 0 })
  const [chosenLabels, setChosenLabels] = useState<ReadonlyArray<string>>([])
  const queryAtCaret =
    caret === undefined || mentions.length === 0
      ? undefined
      : mentionQueryAt(draft, caret)
  const activeMention =
    queryAtCaret !== undefined &&
    chosenLabels.some(
      (label) =>
        queryAtCaret.query.length > label.length &&
        queryAtCaret.query.startsWith(label) &&
        !/[\p{L}\p{N}_]/u.test(queryAtCaret.query.charAt(label.length)),
    )
      ? undefined
      : queryAtCaret
  if (activeMention === undefined && dismissedMention !== undefined)
    setDismissedMention(undefined)
  const matched =
    activeMention === undefined ||
    activeMention.start === dismissedMention ||
    recording !== undefined
      ? []
      : matchingMentions(mentions, activeMention.query)
  const typedMention =
    activeMention === undefined ||
    activeMention.start === dismissedMention ||
    recording !== undefined
      ? undefined
      : activeMention.query
  const reportedMention = useRef<string | undefined>(undefined)
  const reportMention = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null || reportedMention.current === typedMention) return
      reportedMention.current = typedMention
      onMentionQuery?.(typedMention)
    },
    [onMentionQuery, typedMention],
  )
  const awaitingMentions =
    mentionsLoading ||
    (mentionsQuery !== undefined &&
      typedMention !== undefined &&
      mentionsQuery !== typedMention)
  const [keptMentions, setKeptMentions] = useState<{
    readonly start: number
    readonly list: ReadonlyArray<ComposerMention>
  }>()
  if (
    activeMention !== undefined &&
    matched.length > 0 &&
    (keptMentions?.start !== activeMention.start ||
      keptMentions.list.map((mention) => mention.id).join("\n") !==
        matched.map((mention) => mention.id).join("\n"))
  )
    setKeptMentions({ start: activeMention.start, list: matched })
  const [missedMention, setMissedMention] = useState<{
    readonly start: number
    readonly query: string
  }>()
  if (
    activeMention !== undefined &&
    typedMention !== undefined &&
    !awaitingMentions &&
    matched.length === 0 &&
    (missedMention?.start !== activeMention.start ||
      missedMention.query !== typedMention)
  )
    setMissedMention({ start: activeMention.start, query: typedMention })
  const pastMiss =
    activeMention !== undefined &&
    typedMention !== undefined &&
    missedMention?.start === activeMention.start &&
    typedMention
      .toLocaleLowerCase()
      .startsWith(missedMention.query.toLocaleLowerCase())
  const refreshing =
    awaitingMentions &&
    activeMention !== undefined &&
    activeMention.start !== dismissedMention &&
    recording === undefined &&
    !pastMiss
  const suggestions =
    matched.length > 0
      ? matched
      : refreshing && keptMentions?.start === activeMention?.start
        ? (keptMentions?.list ?? [])
        : []
  const mentionsPending = refreshing && suggestions.length === 0
  const mentionListOpen = suggestions.length > 0 || mentionsPending
  const suggestionKey =
    activeMention === undefined
      ? ""
      : `${activeMention.start}:${activeMention.query}`
  const highlighted =
    highlight.key === suggestionKey
      ? Math.min(highlight.index, suggestions.length - 1)
      : 0
  const mentioned = mentionRanges(draft, mentions)
  const backdrop = useRef<HTMLDivElement | null>(null)
  const replaceDraft = (next: string, position: number) => {
    const input = textarea.current
    if (input !== null) {
      input.value = next
      input.setSelectionRange(position, position)
    }
    setCaret(position)
    changeDraft(next)
  }
  const chooseMention = (mention: ComposerMention) => {
    if (activeMention === undefined || caret === undefined) return
    const rest = draft.slice(caret)
    const spaced = /^\s/.test(rest)
    const inserted = `@${mention.label}${spaced ? "" : " "}`
    setChosenLabels((current) => [
      ...current.filter((label) => label !== mention.label).slice(-31),
      mention.label,
    ])
    replaceDraft(
      `${draft.slice(0, activeMention.start)}${inserted}${rest}`,
      activeMention.start + inserted.length + (spaced ? 1 : 0),
    )
  }
  const deleteMention = (input: HTMLTextAreaElement, forward: boolean) => {
    if (input.selectionStart !== input.selectionEnd) return false
    const at = input.selectionStart
    const range = mentioned.find((entry) =>
      forward
        ? at >= entry.start && at < entry.end
        : at > entry.start && at <= entry.end,
    )
    if (range === undefined) return false
    replaceDraft(
      `${draft.slice(0, range.start)}${draft.slice(range.end)}`,
      range.start,
    )
    return true
  }
  const submit = (text: string) => {
    const submitted = resolveComposerMentions(text, mentions)
    if (composer.current)
      sendAnimation?.capture(
        submitted,
        composer.current.getBoundingClientRect(),
      )
    if (clearOnSubmit) changeDraft("")
    onSubmit(submitted)
  }
  const sendable = (text: string) =>
    (text.trim().length > 0 || hasAttachments) &&
    !disabled &&
    !pending &&
    !locationPending
  const canSubmit = sendable(draft) && recording === undefined
  const offersCall =
    call !== undefined &&
    recording === undefined &&
    !pending &&
    draft.trim().length === 0 &&
    !hasAttachments
  const sendDictated = (text: string) => {
    changeDraft(text)
    if (sendable(text)) submit(text)
  }
  const fieldExpanded = expanded && recording === undefined
  const listenWhileRecording = (element: HTMLDivElement | null) => {
    if (element === null || recording === undefined) return undefined
    const form = composer.current
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return
      const target = event.target
      const fromComposer =
        target === document.body ||
        target === document.documentElement ||
        (target instanceof Node && form?.contains(target) === true)
      if (!fromComposer) return
      if (event.key === "Enter") {
        event.preventDefault()
        event.stopPropagation()
        if (recording.phase === "recording") form?.requestSubmit()
        return
      }
      if (
        event.key === "Escape" &&
        recording.onCancel !== undefined &&
        recording.phase !== "stopping"
      ) {
        event.preventDefault()
        event.stopPropagation()
        recording.onCancel()
      }
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  }
  const focusAvailableInput = useCallback(
    (input: HTMLTextAreaElement | null) => {
      textarea.current = input
      if (input === null) return undefined
      if (autoFocus && !disabled && !pending)
        input.focus({ preventScroll: true })
      const observer = new ResizeObserver(([entry]) => {
        if (
          input.value.length > 0 &&
          entry !== undefined &&
          entry.contentRect.height > 23
        ) {
          setExpanded(true)
        }
      })
      observer.observe(input)
      return () => observer.disconnect()
    },
    [autoFocus, disabled, pending],
  )
  return (
    <form
      ref={bindComposer}
      {...stylex.props(s0.composer)}
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault()
        if (recording?.onSend) recording.onSend(sendDictated)
        else if (recording) recording.onStop()
        else if (canSubmit) submit(draft)
      }}
    >
      <div
        ref={reportMention}
        {...stylex.props(
          s1.glass,
          s1.glassFloating,
          s0.field,
          fileDragging && s0.fileDropField,
        )}
      >
        <div
          {...stylex.props(
            s0.attachmentsTrack,
            attachmentsOpen && s0.attachmentsTrackOpen,
          )}
          aria-hidden={attachmentsOpen ? undefined : true}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && !attachmentsOpen)
              setShownAttachments(undefined)
          }}
        >
          <div {...stylex.props(s0.attachmentsClip)}>
            {shownAttachments === undefined ? null : (
              <div
                {...stylex.props(
                  s0.fieldAttachments,
                  fileDragging && s0.fileDropContent,
                )}
              >
                {shownAttachments}
              </div>
            )}
          </div>
        </div>
        <div {...stylex.props(s0.fieldRow, fileDragging && s0.fileDropContent)}>
          <div {...stylex.props(s0.attach, fieldExpanded && s0.bottomControl)}>
            {onCurrentLocation ? (
              <PopupMenu
                label="Add attachment"
                triggerIcon={locationPending ? "running" : "plus"}
                disabled={
                  disabled ||
                  pending ||
                  locationPending ||
                  recording !== undefined
                }
                items={[
                  ...(filesSupported
                    ? [
                        {
                          id: "file",
                          label: "Choose file",
                          icon: "file" as const,
                          onPress: onAttach,
                        },
                      ]
                    : []),
                  {
                    id: "location",
                    label: locationFailed
                      ? "Retry current location"
                      : "Current location",
                    icon: "location",
                    onPress: onCurrentLocation,
                  },
                ]}
              />
            ) : (
              <IconButton
                icon="plus"
                label="Add attachment"
                round
                size={touch ? "touch" : "regular"}
                disabled={disabled || pending || recording !== undefined}
                onPress={onAttach}
              />
            )}
          </div>
          {recording ? (
            <div
              ref={listenWhileRecording}
              {...stylex.props(
                s0.recording,
                s0.recordingInk(senderColor),
                lowContrastAccent(senderColor) && s0.readableInk,
              )}
              role="status"
              aria-label={
                recording.phase === "starting"
                  ? "Starting microphone"
                  : recording.phase === "stopping"
                    ? "Finishing recording"
                    : "Recording dictation"
              }
            >
              <DictationWaveform readLevels={recording.readLevels} />
            </div>
          ) : (
            <div {...stylex.props(s0.input, fieldExpanded && s0.expandedInput)}>
              {mentioned.length === 0 && suggestions.length === 0 ? null : (
                <div
                  ref={(element) => {
                    backdrop.current = element
                    if (element !== null && textarea.current !== null)
                      element.scrollTop = textarea.current.scrollTop
                  }}
                  {...stylex.props(
                    s0.textarea,
                    s0.backdrop,
                    fieldExpanded && s0.expandedTextarea,
                  )}
                  aria-hidden
                >
                  {mentionSegments(draft, mentioned).map((segment) =>
                    segment.mention ? (
                      <mark key={segment.at} {...stylex.props(s0.mentionMark)}>
                        {segment.text}
                      </mark>
                    ) : (
                      <span key={segment.at}>{segment.text}</span>
                    ),
                  )}
                </div>
              )}
              <textarea
                {...stylex.props(
                  s0.textarea,
                  s0.textareaColor(senderColor),
                  fieldExpanded && s0.expandedTextarea,
                )}
                ref={focusAvailableInput}
                data-outer-prompt-input=""
                aria-label={label}
                placeholder={placeholder}
                rows={1}
                value={draft}
                autoFocus={autoFocus}
                disabled={disabled || pending}
                aria-invalid={error !== undefined}
                aria-describedby={error === undefined ? undefined : errorId}
                aria-autocomplete={mentions.length === 0 ? undefined : "list"}
                aria-controls={mentionListOpen ? mentionListId : undefined}
                aria-activedescendant={
                  suggestions.length === 0
                    ? undefined
                    : `${mentionListId}-${highlighted}`
                }
                onChange={(event) => {
                  setCaret(event.currentTarget.selectionStart)
                  changeDraft(event.currentTarget.value)
                }}
                onSelect={(event) =>
                  setCaret(event.currentTarget.selectionStart)
                }
                onScroll={(event) => {
                  if (backdrop.current !== null)
                    backdrop.current.scrollTop = event.currentTarget.scrollTop
                }}
                onBlur={() => setCaret(undefined)}
                onKeyDown={(event) => {
                  if (
                    (event.key === "Backspace" || event.key === "Delete") &&
                    !event.nativeEvent.isComposing &&
                    deleteMention(event.currentTarget, event.key === "Delete")
                  ) {
                    event.preventDefault()
                    return
                  }
                  const chosen = suggestions[highlighted]
                  if (chosen !== undefined && activeMention !== undefined) {
                    const control =
                      event.ctrlKey && !event.metaKey && !event.altKey
                    const down =
                      event.key === "ArrowDown" ||
                      (control && event.key.toLowerCase() === "n")
                    const up =
                      event.key === "ArrowUp" ||
                      (control && event.key.toLowerCase() === "p")
                    if (down || up) {
                      event.preventDefault()
                      const step = down ? 1 : -1
                      const index =
                        (highlighted + step + suggestions.length) %
                        suggestions.length
                      setHighlight({ key: suggestionKey, index })
                      document
                        .getElementById(`${mentionListId}-${index}`)
                        ?.scrollIntoView({ block: "nearest" })
                      return
                    }
                    if (
                      (event.key === "Enter" || event.key === "Tab") &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      chooseMention(chosen)
                      return
                    }
                    if (event.key === "Escape") {
                      event.preventDefault()
                      event.stopPropagation()
                      setDismissedMention(activeMention.start)
                      return
                    }
                  }
                  if (
                    chosen === undefined &&
                    mentionsPending &&
                    event.key === "Escape"
                  ) {
                    event.preventDefault()
                    event.stopPropagation()
                    setDismissedMention(activeMention.start)
                    return
                  }
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault()
                    if (canSubmit) submit(draft)
                  }
                }}
              />
            </div>
          )}
          <div {...stylex.props(s0.voice, fieldExpanded && s0.bottomControl)}>
            {recording ? (
              <RecordingDuration
                running={recording.phase === "recording"}
                color={senderColor}
                readable={lowContrastAccent(senderColor)}
              />
            ) : onVoice === undefined ? null : (
              <IconButton
                icon="microphone"
                label="Start voice input"
                disabled={disabled || pending}
                round
                size={touch ? "touch" : "regular"}
                onPress={onVoice}
              />
            )}
          </div>
          {recording?.phase === "stopping" ? (
            <span {...stylex.props(s0.transcribing, touch && s0.touchSend)}>
              <Icon
                name="running"
                size={20}
                tone="inherit"
                label="Transcribing dictation"
              />
            </span>
          ) : recording ? (
            <button
              key="stop"
              type="button"
              {...stylex.props(
                s1.button,
                s0.stop,
                s0.sendColor(senderColor, messageForegroundColor(senderColor)),
                lowContrastAccent(senderColor) && s0.readableStop,
                touch && s0.touchSend,
              )}
              aria-label="Stop dictation"
              onClick={recording.onStop}
            >
              <span {...stylex.props(s0.stopSquare)} />
            </button>
          ) : offersCall ? (
            <Tooltip content={call.label}>
              <button
                {...stylex.props(
                  s1.button,
                  s0.send,
                  s0.sendColor(
                    senderColor,
                    messageForegroundColor(senderColor),
                  ),
                  fieldExpanded && s0.bottomControl,
                  touch && s0.touchSend,
                )}
                type="button"
                aria-label={call.label}
                disabled={disabled || call.pending}
                onClick={call.onStart}
              >
                <Icon name="voice" size={20} tone="inherit" />
              </button>
            </Tooltip>
          ) : (
            <button
              {...stylex.props(
                s1.button,
                s0.send,
                s0.sendColor(senderColor, messageForegroundColor(senderColor)),
                fieldExpanded && s0.bottomControl,
                touch && s0.touchSend,
              )}
              type="submit"
              aria-label={pending ? "Sending message" : "Send message"}
              disabled={!canSubmit}
            >
              <Icon
                name={pending ? "running" : "send"}
                size={22}
                tone="inherit"
              />
            </button>
          )}
        </div>
        {fileDragging ? (
          <div
            {...stylex.props(s0.fileDropPrompt)}
            role="status"
            data-outer-file-drop-prompt=""
          >
            <Icon name="file" size={18} tone="inherit" />
            <span>{fileDropLabel}</span>
          </div>
        ) : null}
      </div>
      {mentionListOpen ? (
        <ul
          ref={(popup) => {
            const parent = popup?.parentElement
            const mirror = backdrop.current
            if (
              !popup ||
              !parent ||
              mirror === null ||
              activeMention === undefined
            )
              return undefined
            return followMentionStart(
              popup,
              parent,
              mirror,
              activeMention.start,
            )
          }}
          {...stylex.props(menu.surface, s0.mentions)}
          id={mentionListId}
          role="listbox"
          aria-label="Mentions"
        >
          {suggestions.map((mention, index) => (
            <li
              key={mention.id}
              {...stylex.props(
                menu.item,
                s0.mention,
                index === highlighted && menu.itemActive,
              )}
              id={`${mentionListId}-${index}`}
              role="option"
              aria-label={[mention.group, mention.label, mention.detail]
                .filter((part) => part !== undefined)
                .join(", ")}
              aria-selected={index === highlighted}
              onMouseDown={(event) => event.preventDefault()}
              onPointerEnter={() => setHighlight({ key: suggestionKey, index })}
              onClick={() => chooseMention(mention)}
            >
              {mention.icon === undefined ? null : (
                <span {...stylex.props(menu.itemIcon)}>
                  <Icon name={mention.icon} size={16} tone="inherit" />
                </span>
              )}
              <span {...stylex.props(s0.mentionLabel)}>{mention.label}</span>
              {mention.detail === undefined ? null : (
                <span {...stylex.props(s0.mentionDetail)}>
                  {mention.detail}
                </span>
              )}
            </li>
          ))}
          {mentionsPending ? (
            <li
              {...stylex.props(menu.item, s0.mention, s0.mentionLoading)}
              role="status"
              aria-label="Loading tasks"
              aria-busy="true"
            >
              <span {...stylex.props(skeleton.block, s0.mentionLoadingLine)} />
            </li>
          ) : null}
        </ul>
      ) : null}
      {error === undefined ? null : (
        <div {...stylex.props(s0.error)} role="alert" id={errorId}>
          {error}
        </div>
      )}
    </form>
  )
}
