import fs from "node:fs"
import computerPath from "node:path"
import { writeFileEnsuringParentDir } from "@main/services/server-files"
import { StartupAccentSchema } from "@/shared/startup-accent"
import { Effect, Option, Schema } from "effect"

export interface StartupAccentStore {
  readonly read: () => Option.Option<string>
  readonly remember: (accent: string) => void
}

const decodeStartupAccentFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ accent: StartupAccentSchema })),
)

const asError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause))

export const makeStartupAccentStore = (input: {
  readonly directory: string
  readonly logWarn: (message: string, metadata: { error: Error }) => void
}): StartupAccentStore => {
  const file = computerPath.join(input.directory, "startup-accent.json")
  let cached: Option.Option<string> | undefined
  const read = (): Option.Option<string> => {
    cached ??= Effect.runSync(
      Effect.gen(function* () {
        const exists = yield* Effect.try({
          try: () => fs.existsSync(file),
          catch: asError,
        })
        if (!exists) return Option.none<string>()
        const raw = yield* Effect.try({
          try: () => fs.readFileSync(file, "utf-8"),
          catch: asError,
        })
        const saved = yield* decodeStartupAccentFile(raw)
        return Option.some(saved.accent)
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            input.logWarn("failed to read the startup accent", { error })
            return Option.none<string>()
          }),
        ),
      ),
    )
    return cached
  }
  const remember = (accent: string) => {
    const current = read()
    if (Option.isSome(current) && current.value === accent) return
    cached = Option.some(accent)
    Effect.runSync(
      Effect.try({
        try: () => writeFileEnsuringParentDir(file, JSON.stringify({ accent })),
        catch: asError,
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            input.logWarn("failed to save the startup accent", { error }),
          ),
        ),
      ),
    )
  }
  return { read, remember }
}
