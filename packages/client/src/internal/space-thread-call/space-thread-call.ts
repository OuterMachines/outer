import {
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Schedule,
  Scope,
} from "effect"

export class SpaceThreadCallDeviceError extends Data.TaggedError(
  "SpaceThreadCallDeviceError",
)<{ readonly message: string }> {}

export interface SpaceThreadCallDevice {
  readonly stream: MediaStream
  readonly microphone: MediaStreamTrack
  readonly speaker: HTMLAudioElement
  readonly readLevels: () => ReadonlyArray<number>
}

const callLevelHistory = 64
const callLevelSpacing = Duration.millis(50)
const liveCallLevels = new Map<string, () => ReadonlyArray<number>>()

export const readSpaceThreadCallLevels = (
  space: string,
): ReadonlyArray<number> => liveCallLevels.get(space)?.() ?? []

export const showSpaceThreadCallLevels = (
  space: string,
  device: SpaceThreadCallDevice,
) =>
  Effect.acquireRelease(
    Effect.sync(() => liveCallLevels.set(space, device.readLevels)),
    () =>
      Effect.sync(() => {
        if (liveCallLevels.get(space) === device.readLevels)
          liveCallLevels.delete(space)
      }),
  )

const analyserLevel = (
  analyser: AnalyserNode,
  samples: Float32Array<ArrayBuffer>,
) => {
  analyser.getFloatTimeDomainData(samples)
  const rms = Math.sqrt(
    samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length,
  )
  return Math.min(1, Math.sqrt(rms) * 2)
}

const meterCallAudio = (
  stream: MediaStream,
  microphone: MediaStreamTrack,
  speaker: HTMLAudioElement,
) =>
  Effect.gen(function* () {
    let levels: ReadonlyArray<number> = []
    const readLevels = () => levels
    const context = yield* Effect.acquireRelease(
      Effect.try(() => new AudioContext()),
      (context) => Effect.tryPromise(() => context.close()).pipe(Effect.ignore),
    ).pipe(Effect.option)
    if (Option.isNone(context)) return readLevels
    const meter = (source: MediaStream) => {
      const analyser = context.value.createAnalyser()
      analyser.fftSize = 256
      context.value.createMediaStreamSource(source).connect(analyser)
      return analyser
    }
    const samples = new Float32Array(256)
    const spoken = yield* Effect.try(() => meter(stream)).pipe(Effect.option)
    let heard:
      | { readonly from: MediaStream; readonly analyser: AnalyserNode }
      | undefined
    const sample = Effect.sync(() => {
      const playing = speaker.srcObject
      if (playing instanceof MediaStream && heard?.from !== playing) {
        try {
          heard = { from: playing, analyser: meter(playing) }
        } catch {
          heard = undefined
        }
      }
      const said =
        microphone.enabled && Option.isSome(spoken)
          ? analyserLevel(spoken.value, samples)
          : 0
      const answered =
        heard === undefined ? 0 : analyserLevel(heard.analyser, samples)
      levels = [...levels.slice(1 - callLevelHistory), Math.max(said, answered)]
    })
    yield* Effect.tryPromise(() => context.value.resume()).pipe(Effect.ignore)
    yield* Effect.forkScoped(
      sample.pipe(Effect.repeat(Schedule.fixed(callLevelSpacing))),
    )
    return readLevels
  })

export interface SpaceThreadCallLine<E> {
  readonly attempt: (
    taskId: string,
  ) => Effect.Effect<
    { readonly attemptId?: string | undefined; readonly ended: boolean },
    E
  >
  readonly answer: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly sdp: string
  }) => Effect.Effect<string, E>
  readonly changes?: (
    taskId: string,
  ) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
}

type CallAttempt = {
  readonly attemptId?: string | undefined
  readonly ended: boolean
}

const firstAttemptWait = "2 minutes"
const nextAttemptWait = "60 seconds"
const attemptPoll = Duration.millis(500)
const attemptWatch = Duration.seconds(2)
const pickupVolume = 0.16
const pickupNotes = [
  { frequency: 783.99, startsAt: 0, seconds: 0.2 },
  { frequency: 1174.66, startsAt: 0.11, seconds: 0.5 },
]
const pickupSeconds = 0.61

const attemptUntil = <E, R>(input: {
  readonly line: SpaceThreadCallLine<unknown>
  readonly taskId: string
  readonly read: Effect.Effect<CallAttempt, E, R>
  readonly until: (found: CallAttempt) => boolean
  readonly spacing: Duration.Input
}) =>
  Effect.gen(function* () {
    const changed =
      input.line.changes === undefined
        ? Effect.sleep(input.spacing)
        : yield* input.line.changes(input.taskId)
    while (true) {
      const found = yield* input.read
      if (input.until(found)) return found
      yield* changed
    }
  }).pipe(Effect.scoped)

const noMicrophone = "No microphone was found."
const microphoneRefused =
  "Microphone access is unavailable. Allow microphone access and try again."

const deviceFailure = (message: string) => () =>
  new SpaceThreadCallDeviceError({ message })

const microphoneFailure = (cause: unknown) =>
  new SpaceThreadCallDeviceError({
    message:
      cause instanceof DOMException &&
      (cause.name === "NotFoundError" || cause.name === "OverconstrainedError")
        ? noMicrophone
        : microphoneRefused,
  })

export const openSpaceThreadCallDevice = (
  scope: Scope.Scope,
): Effect.Effect<SpaceThreadCallDevice, SpaceThreadCallDeviceError> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => navigator.mediaDevices.getUserMedia({ audio: true }),
      catch: microphoneFailure,
    }).pipe(
      Effect.flatMap((stream) => {
        const microphone = stream.getAudioTracks()[0]
        return microphone === undefined
          ? Effect.fail(
              new SpaceThreadCallDeviceError({ message: noMicrophone }),
            )
          : Effect.succeed({ stream, microphone, speaker: new Audio() })
      }),
    ),
    (device) =>
      Effect.sync(() => {
        device.speaker.pause()
        device.speaker.srcObject = null
        device.stream.getTracks().forEach((track) => track.stop())
      }),
  ).pipe(
    Effect.flatMap((device) =>
      meterCallAudio(device.stream, device.microphone, device.speaker).pipe(
        Effect.map((readLevels) => ({ ...device, readLevels })),
      ),
    ),
    Scope.provide(scope),
  )

const playPickupNote = (
  context: AudioContext,
  note: (typeof pickupNotes)[number],
) => {
  const startsAt = context.currentTime + note.startsAt
  const endsAt = startsAt + note.seconds
  const oscillator = context.createOscillator()
  const volume = context.createGain()
  oscillator.frequency.value = note.frequency
  volume.gain.setValueAtTime(0.0001, startsAt)
  volume.gain.exponentialRampToValueAtTime(pickupVolume, startsAt + 0.012)
  volume.gain.exponentialRampToValueAtTime(0.0001, endsAt)
  oscillator.connect(volume).connect(context.destination)
  oscillator.start(startsAt)
  oscillator.stop(endsAt)
}

export const playSpaceThreadCallPickupSound = Effect.acquireUseRelease(
  Effect.try(() => new AudioContext()),
  (context) =>
    Effect.tryPromise(() => context.resume()).pipe(
      Effect.tap(() =>
        Effect.sync(() =>
          pickupNotes.forEach((note) => playPickupNote(context, note)),
        ),
      ),
      Effect.andThen(Effect.sleep(`${pickupSeconds} seconds`)),
      Effect.timeout("2 seconds"),
    ),
  (context) => Effect.tryPromise(() => context.close()).pipe(Effect.ignore),
).pipe(Effect.ignore)

const nextAttempt = <E>(
  line: SpaceThreadCallLine<E>,
  taskId: string,
  taken: ReadonlySet<string>,
) =>
  attemptUntil({
    line,
    taskId,
    read: line.attempt(taskId),
    until: (found) =>
      found.ended ||
      (found.attemptId !== undefined && !taken.has(found.attemptId)),
    spacing: attemptPoll,
  }).pipe(
    Effect.timeoutOption(taken.size === 0 ? firstAttemptWait : nextAttemptWait),
    Effect.map((found) =>
      Option.flatMap(found, (attempt) =>
        attempt.ended || attempt.attemptId === undefined
          ? Option.none()
          : Option.some(attempt.attemptId),
      ),
    ),
  )

const leg = <E>(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly device: SpaceThreadCallDevice
  readonly line: SpaceThreadCallLine<E>
  readonly onConnected: Effect.Effect<void>
  readonly onAnswered: Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const peer = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new RTCPeerConnection(),
        catch: deviceFailure("Calls are unavailable on this device."),
      }),
      (peer) => Effect.sync(() => peer.close()),
    )
    const ended = yield* Deferred.make<void>()
    const end = () => Deferred.doneUnsafe(ended, Exit.void)
    peer.addTrack(input.device.microphone, input.device.stream)
    peer.createDataChannel("oai-events").addEventListener("close", end)
    peer.addEventListener("track", (event) => {
      input.device.speaker.srcObject =
        event.streams[0] ?? new MediaStream([event.track])
      void input.device.speaker.play().catch(() => undefined)
    })
    peer.addEventListener("connectionstatechange", () => {
      if (peer.connectionState === "connected")
        Effect.runFork(input.onConnected)
      if (
        peer.connectionState === "failed" ||
        peer.connectionState === "closed"
      )
        end()
    })
    const offer = yield* Effect.tryPromise({
      try: async () => {
        const description = await peer.createOffer()
        await peer.setLocalDescription(description)
        if (!description.sdp) throw new Error("The offer has no description.")
        return description.sdp
      },
      catch: deviceFailure("The call's audio could not be set up."),
    })
    const answer = yield* input.line.answer({
      taskId: input.taskId,
      attemptId: input.attemptId,
      sdp: offer,
    })
    yield* Effect.tryPromise({
      try: () => peer.setRemoteDescription({ type: "answer", sdp: answer }),
      catch: deviceFailure("The call's audio could not connect."),
    })
    yield* input.onAnswered
    yield* Effect.raceFirst(
      Deferred.await(ended),
      attemptUntil({
        line: input.line,
        taskId: input.taskId,
        read: input.line.attempt(input.taskId).pipe(
          Effect.orElseSucceed(() => ({
            attemptId: input.attemptId,
            ended: false,
          })),
        ),
        until: (found) => found.ended || found.attemptId !== input.attemptId,
        spacing: attemptWatch,
      }),
    )
  })

const attemptStillRuns = <E>(
  line: SpaceThreadCallLine<E>,
  taskId: string,
  attemptId: string,
) =>
  line
    .attempt(taskId)
    .pipe(Effect.map((found) => !found.ended && found.attemptId === attemptId))

export const runSpaceThreadCall = <E>(input: {
  readonly taskId: string
  readonly device: SpaceThreadCallDevice
  readonly line: SpaceThreadCallLine<E>
  readonly onConnected: Effect.Effect<void>
  readonly onAnswered: Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const taken = new Set<string>()
    while (true) {
      const attemptId = yield* nextAttempt(input.line, input.taskId, taken)
      if (Option.isNone(attemptId)) return
      taken.add(attemptId.value)
      const joined = { ...input, attemptId: attemptId.value }
      yield* Effect.scoped(leg(joined))
      let rejoined = true
      while (
        rejoined &&
        (yield* attemptStillRuns(input.line, input.taskId, attemptId.value))
      )
        rejoined = yield* Effect.scoped(leg(joined)).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
    }
  })

export const hungUpCallSettles = <E>(input: {
  readonly taskId: string
  readonly line: SpaceThreadCallLine<E>
}) =>
  attemptUntil({
    line: input.line,
    taskId: input.taskId,
    read: input.line.attempt(input.taskId),
    until: (found) => found.ended,
    spacing: attemptPoll,
  }).pipe(Effect.timeoutOption("10 seconds"), Effect.map(Option.isSome))
