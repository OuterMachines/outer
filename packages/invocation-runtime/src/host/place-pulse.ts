import { BunFileSystem } from "@effect/platform-bun"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"

const PLACE_PULSE_ENVIRONMENT = "OUTER_PLACE_PULSE"
const PLACE_PULSE_READ_EVERY_MS = 2_000

type PlacePulse = {
  readonly quietForMs: (now: number) => number | undefined
}

const readPulse = (path: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const text = yield* (yield* FileSystem).readFileString(path)
      const beat = Number(text.trim())
      return Number.isFinite(beat) && beat > 0 ? beat : undefined
    }).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.orElseSucceed(() => undefined),
    ),
  )

export const watchPlacePulse = (
  environment: Readonly<Record<string, string | undefined>>,
): PlacePulse => {
  const path = environment[PLACE_PULSE_ENVIRONMENT]?.trim()
  if (path === undefined || !path.startsWith("/"))
    return { quietForMs: () => undefined }
  let beatAt: number | undefined
  let reading = false
  const refresh = () => {
    if (reading) return
    reading = true
    void readPulse(path).then((beat) => {
      reading = false
      if (beat !== undefined) beatAt = beat
    })
  }
  refresh()
  setInterval(refresh, PLACE_PULSE_READ_EVERY_MS).unref()
  return {
    quietForMs: (now) => (beatAt === undefined ? undefined : now - beatAt),
  }
}
