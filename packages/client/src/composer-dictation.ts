import { useAction, useResource } from "@outer/constellation/react-dom"
import { Effect, Fiber } from "effect"
import { useCallback, useRef, useState } from "react"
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
  const [pendingRequestId, setPendingRequestId] = useState<string>()
  const [sendWhenTranscribed, setSendWhenTranscribed] = useState<{
    readonly send: SendDictatedDraft
  }>()
  const delivered = useRef<number | null>(null)
  const encodingFiber = useRef<Fiber.Fiber<unknown, unknown> | undefined>(
    undefined,
  )
  const mounted = useRef(true)
  const activeSpace = useRef(input.space)
  const interruptEncoding = useCallback(() => {
    const fiber = encodingFiber.current
    encodingFiber.current = undefined
    if (fiber !== undefined) {
      Effect.runFork(Fiber.interrupt(fiber))
    }
  }, [])
  if (activeSpace.current !== input.space) {
    activeSpace.current = input.space
    interruptEncoding()
    if (pendingRequestId !== undefined) setPendingRequestId(undefined)
    if (sendWhenTranscribed !== undefined) setSendWhenTranscribed(undefined)
  }
  const latestMatchesPending =
    pendingRequestId !== undefined &&
    ((latest._tag === "succeeded" &&
      latest.value.requestId === pendingRequestId) ||
      (latest._tag === "expected-failure" &&
        latest.presentation.requestId === pendingRequestId))
  if (latestMatchesPending) {
    setPendingRequestId(undefined)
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
              if (!mounted.current || delivered.current === executionId) return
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
    const previousFiber = encodingFiber.current
    if (previousFiber !== undefined) {
      encodingFiber.current = undefined
      Effect.runFork(Fiber.interrupt(previousFiber))
    }
    const requestId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    setPreparing(true)
    const fiber = Effect.runFork(
      (service.recordingFormat === "pcm_wav_24khz"
        ? browserPcmWav24k(audio)
        : Effect.succeed(audio)
      ).pipe(
        Effect.tap((prepared) =>
          Effect.sync(() => {
            if (!mounted.current || encodingFiber.current !== fiber) return
            setPendingRequestId(requestId)
            transcribe.execute({
              version: 1,
              requestId,
              transcription: {
                dictationServiceId: service.dictationServiceId,
                spaceSlug: input.space,
                mimeType: prepared.mimeType,
                dataBase64: Base64.encode(prepared.bytes),
              },
            })
          }),
        ),
        Effect.catch((failure) =>
          Effect.sync(() => {
            if (mounted.current && encodingFiber.current === fiber) {
              setError(failure.message)
            }
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (encodingFiber.current === fiber) {
              encodingFiber.current = undefined
            }
            if (mounted.current) {
              setPreparing(false)
            }
          }),
        ),
      ),
    )
    encodingFiber.current = fiber
  }
  const recording = useComposerRecording(browserComposerRecording, send)
  const mount = useCallback(() => {
    mounted.current = true
    const unmountRecording = recording.mount()
    return () => {
      mounted.current = false
      interruptEncoding()
      unmountRecording()
    }
  }, [interruptEncoding, recording.mount])
  const transcribing = preparing || pendingRequestId !== undefined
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
      interruptEncoding()
      setPendingRequestId(undefined)
      setSendWhenTranscribed(undefined)
      recording.cancel()
    },
    stopAndSend: (send: SendDictatedDraft) => {
      setSendWhenTranscribed({ send })
      recording.stop()
    },
    mount,
  }
}
