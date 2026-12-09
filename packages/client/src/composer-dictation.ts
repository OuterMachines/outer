import { useAction, useResource } from "@outer/constellation/react-dom"
import { Effect } from "effect"
import { useRef, useState } from "react"
import {
  browserComposerRecording,
  browserPcmWav24k,
} from "#browser-composer-recording"
import {
  type ComposerRecordedAudio,
  useComposerRecording,
} from "#composer-recording"
import {
  DictationTranscribeAction,
  OuterDictationResource,
} from "#dictation-data"
import * as Base64 from "effect/encoding/Base64"

const NO_DICTATION_SERVICE =
  "This Space's agent has no dictation service. Choose one on the agent in Settings > Agents."

export const withDictatedText = (draft: string, text: string) =>
  draft.trim() === ""
    ? text
    : /\s$/u.test(draft)
      ? `${draft}${text}`
      : `${draft} ${text}`

export type SendDictatedDraft = (draft: string) => void

export function useComposerDictation(input: {
  readonly space: string
  readonly onText: (text: string, send?: SendDictatedDraft) => void
}) {
  const selection = useResource(OuterDictationResource, {
    version: 1,
    space: input.space,
  })
  const transcribe = useAction(DictationTranscribeAction)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string>()
  const latest = transcribe.state.latest
  const latestExecution = latest._tag === "none" ? null : latest.executionId
  const [sentAfter, setSentAfter] = useState<typeof latestExecution>()
  const [sendWhenTranscribed, setSendWhenTranscribed] = useState<{
    readonly send: SendDictatedDraft
  }>()
  const delivered = useRef<number | null>(null)
  if (sentAfter !== undefined && latestExecution !== sentAfter) {
    setSentAfter(undefined)
    setSendWhenTranscribed(undefined)
    const sendDraft = sendWhenTranscribed?.send
    if (latest._tag === "expected-failure") setError(latest.presentation.label)
    else if (
      latest._tag === "succeeded" &&
      (latest.value.text !== "" || sendDraft !== undefined)
    ) {
      const { executionId, value } = latest
      const deliver = input.onText
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (delivered.current === executionId) return
              delivered.current = executionId
              deliver(value.text, sendDraft)
            }),
          ),
        ),
      )
    }
  }
  const choices =
    selection.status === "ready" || selection.status === "refreshing"
      ? selection.value
      : undefined
  const service = choices?.services.find(
    (candidate) =>
      candidate.dictationServiceId === choices.selectedDictationServiceId &&
      candidate.available !== false,
  )
  const available = choices !== undefined && service !== undefined
  const send = (audio: ComposerRecordedAudio) => {
    if (service === undefined) {
      setError(NO_DICTATION_SERVICE)
      return
    }
    setPreparing(true)
    Effect.runFork(
      (service.recordingFormat === "pcm_wav_24khz"
        ? browserPcmWav24k(audio)
        : Effect.succeed(audio)
      ).pipe(
        Effect.tap((prepared) =>
          Effect.sync(() => {
            setSentAfter(latestExecution)
            transcribe.execute({
              version: 1,
              transcription: {
                dictationServiceId: service.dictationServiceId,
                spaceSlug: input.space,
                mimeType: prepared.mimeType,
                dataBase64: Base64.encode(prepared.bytes),
              },
            })
          }),
        ),
        Effect.catch((failure) => Effect.sync(() => setError(failure.message))),
        Effect.ensuring(Effect.sync(() => setPreparing(false))),
      ),
    )
  }
  const recording = useComposerRecording(browserComposerRecording, send)
  const transcribing = preparing || sentAfter !== undefined
  return {
    phase:
      recording.phase === "idle" && transcribing ? "stopping" : recording.phase,
    readLevels: recording.readLevels,
    available,
    error: recording.error ?? error,
    start: () => {
      setError(undefined)
      if (choices !== undefined && service === undefined) {
        setError(NO_DICTATION_SERVICE)
        return
      }
      setSendWhenTranscribed(undefined)
      recording.start()
    },
    stop: recording.stop,
    cancel: () => {
      setSendWhenTranscribed(undefined)
      recording.cancel()
    },
    stopAndSend: (send: SendDictatedDraft) => {
      setSendWhenTranscribed({ send })
      recording.stop()
    },
    mount: recording.mount,
  }
}
