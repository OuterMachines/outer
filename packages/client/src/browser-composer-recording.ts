import { Deferred, Effect } from "effect"
import type {
  ComposerRecordedAudio,
  ComposerRecordingPlatform,
} from "#composer-recording"

const PCM_WAV_SAMPLE_RATE = 24_000
const PCM_WAV_HEADER_BYTES = 44

const writeAscii = (view: DataView, offset: number, text: string) =>
  Array.from(text).forEach((character, index) =>
    view.setUint8(offset + index, character.charCodeAt(0)),
  )

const pcmWav = (buffer: AudioBuffer): ComposerRecordedAudio => {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index),
  )
  const dataBytes = buffer.length * 2
  const bytes = new Uint8Array(PCM_WAV_HEADER_BYTES + dataBytes)
  const view = new DataView(bytes.buffer)
  writeAscii(view, 0, "RIFF")
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, "WAVE")
  writeAscii(view, 12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, PCM_WAV_SAMPLE_RATE, true)
  view.setUint32(28, PCM_WAV_SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, "data")
  view.setUint32(40, dataBytes, true)
  for (let frame = 0; frame < buffer.length; frame += 1) {
    const mixed =
      channels.reduce((sum, channel) => sum + (channel[frame] ?? 0), 0) /
      Math.max(1, channels.length)
    const sample = Math.max(-1, Math.min(1, mixed))
    view.setInt16(
      PCM_WAV_HEADER_BYTES + frame * 2,
      sample < 0 ? sample * 0x8000 : sample * 0x7fff,
      true,
    )
  }
  return { bytes, mimeType: "audio/wav" }
}

export const browserPcmWav24k = (audio: ComposerRecordedAudio) =>
  Effect.gen(function* () {
    const context = yield* Effect.try({
      try: () => new OfflineAudioContext(1, 1, PCM_WAV_SAMPLE_RATE),
      catch: () => new Error("Audio recording is unavailable in this browser."),
    })
    const decoded = yield* Effect.tryPromise({
      try: () => context.decodeAudioData(new Uint8Array(audio.bytes).buffer),
      catch: () => new Error("Could not read the recording. Try again."),
    })
    return pcmWav(decoded)
  })

export const browserComposerRecording: ComposerRecordingPlatform = {
  open: (stopped) =>
    Effect.gen(function* () {
      const stopWhenHidden = () => {
        if (document.hidden)
          Effect.runSync(Deferred.succeed(stopped, undefined))
      }
      document.addEventListener("visibilitychange", stopWhenHidden)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          document.removeEventListener("visibilitychange", stopWhenHidden),
        ),
      )
      const stream = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => navigator.mediaDevices.getUserMedia({ audio: true }),
          catch: () =>
            new Error(
              "Microphone access is unavailable. Allow microphone access and try again.",
            ),
        }),
        (stream) =>
          Effect.sync(() =>
            stream.getTracks().forEach((track) => track.stop()),
          ),
      )
      if (yield* Deferred.isDone(stopped)) return undefined
      const context = yield* Effect.acquireRelease(
        Effect.try({
          try: () => new AudioContext(),
          catch: () =>
            new Error("Audio recording is unavailable in this browser."),
        }),
        (context) =>
          Effect.tryPromise(() => context.close()).pipe(Effect.ignore),
      )
      const analyser = yield* Effect.try({
        try: () => context.createAnalyser(),
        catch: () =>
          new Error("Audio recording is unavailable in this browser."),
      })
      analyser.fftSize = 256
      const source = yield* Effect.try({
        try: () => context.createMediaStreamSource(stream),
        catch: () => new Error("Could not read microphone audio. Try again."),
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => source.disconnect()))
      yield* Effect.try({
        try: () => source.connect(analyser),
        catch: () => new Error("Could not read microphone audio. Try again."),
      })
      const recorder = yield* Effect.try({
        try: () => new MediaRecorder(stream),
        catch: () =>
          new Error("Audio recording is unavailable in this browser."),
      })
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (recorder.state !== "inactive") recorder.stop()
        }),
      )
      const chunks: Blob[] = []
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      })
      const samples = new Float32Array(analyser.fftSize)
      return {
        start: Effect.tryPromise({
          try: async () => {
            await context.resume()
            recorder.start(250)
          },
          catch: () => new Error("Could not start recording. Try again."),
        }),
        level: Effect.try({
          try: () => {
            if (
              stream
                .getAudioTracks()
                .every((track) => track.readyState === "ended")
            )
              throw new Error("Microphone disconnected")
            analyser.getFloatTimeDomainData(samples)
            const rms = Math.sqrt(
              samples.reduce((sum, sample) => sum + sample * sample, 0) /
                samples.length,
            )
            return Math.min(1, Math.sqrt(rms) * 2)
          },
          catch: () => new Error("Recording was interrupted. Try again."),
        }),
        finish: Effect.callback<Blob, Error>((resume) => {
          const complete = () =>
            resume(
              Effect.succeed(new Blob(chunks, { type: recorder.mimeType })),
            )
          const fail = () =>
            resume(
              Effect.fail(new Error("Could not finish recording. Try again.")),
            )
          recorder.addEventListener("stop", complete, { once: true })
          recorder.addEventListener("error", fail, { once: true })
          if (recorder.state === "inactive") complete()
          else recorder.stop()
          return Effect.sync(() => {
            recorder.removeEventListener("stop", complete)
            recorder.removeEventListener("error", fail)
          })
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.flatMap((blob) =>
            Effect.tryPromise(async () => ({
              bytes: new Uint8Array(await blob.arrayBuffer()),
              mimeType: blob.type,
            })),
          ),
          Effect.mapError(
            () => new Error("Could not finish recording. Try again."),
          ),
        ),
      }
    }),
}
