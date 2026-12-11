import { type Duration, Option, Schema } from "effect"

/** Storage keys that switch fixture behaviours on where the location cannot carry them. */
export const SPACE_THREAD_FIXTURE_STREAM_STORAGE_KEY = "outer-fixture-stream"
export const SPACE_THREAD_FIXTURE_PRELOAD_STORAGE_KEY = "outer-fixture-preload"
const SETUP_FIXTURE_STORAGE_KEY = "outer-fixture-setup"
const SETUP_FIXTURE_HOME_STORAGE_KEY = "outer-fixture-home"
const SETUP_FIXTURE_CODEX_STORAGE_KEY = "outer-fixture-codex"

/** The interval used when streaming is switched on without a value. */
const SPACE_THREAD_FIXTURE_STREAM_DEFAULT = "1 second" as const

/** How many turns preloading seeds when switched on without a value. */
const SPACE_THREAD_FIXTURE_PRELOAD_DEFAULT = 5000

const decodeSpaceCount = Schema.decodeUnknownOption(
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 500 }),
  ),
)

export interface SpaceThreadFixtureOptions {
  readonly spaceCount?: number | undefined
  /** Appends a synthetic Space turn on this interval while a Space is observed. */
  readonly stream?:
    | {
        readonly every: Duration.Input
        /** Coalescing frame in milliseconds; omitted means the fixture default. */
        readonly frame?: number | undefined
      }
    | undefined
  /** Seeds every Space with this many synthetic turns before the first publication. */
  readonly preload?: { readonly messages: number } | undefined
}

const readStorage = (
  storage: Pick<Storage, "getItem"> | undefined,
  key: string,
) => {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

const UNIT_MILLIS = new Map([
  ["ms", 1],
  ["milli", 1],
  ["millis", 1],
  ["s", 1_000],
  ["second", 1_000],
  ["seconds", 1_000],
  ["m", 60_000],
  ["minute", 60_000],
  ["minutes", 60_000],
])

const parseEvery = (raw: string): Duration.Input => {
  if (raw === "" || raw === "true") return SPACE_THREAD_FIXTURE_STREAM_DEFAULT
  // A bare number is milliseconds; otherwise "500 millis", "2 seconds",
  // "1s" and the like. Anything unreadable falls back to the default.
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/iu.exec(raw)
  if (match === null) return SPACE_THREAD_FIXTURE_STREAM_DEFAULT
  const unit = match[2] === "" ? 1 : UNIT_MILLIS.get(match[2]!.toLowerCase())
  const millis = unit === undefined ? undefined : Number(match[1]) * unit
  return millis === undefined || millis <= 0
    ? SPACE_THREAD_FIXTURE_STREAM_DEFAULT
    : millis
}

const parseMessages = (raw: string): number => {
  if (raw === "" || raw === "true") return SPACE_THREAD_FIXTURE_PRELOAD_DEFAULT
  const count = Number(raw)
  return Number.isInteger(count) && count > 0
    ? count
    : SPACE_THREAD_FIXTURE_PRELOAD_DEFAULT
}

/**
 * Reads the client fixture's switches: `?stream` or `?stream=<duration>` and
 * `?preload` or `?preload=<count>` on the location, or the same values under
 * the storage keys for hosts whose location a developer cannot edit, such as
 * the Desktop fixture. Unset switches leave the fixture as it ships.
 */
export const readSpaceThreadFixtureOptions = (source: {
  readonly search: string
  readonly storage?: Pick<Storage, "getItem"> | undefined
}): SpaceThreadFixtureOptions => {
  const params = new URLSearchParams(source.search)
  const stream =
    params.get("stream") ??
    readStorage(source.storage, SPACE_THREAD_FIXTURE_STREAM_STORAGE_KEY)
  const preload =
    params.get("preload") ??
    readStorage(source.storage, SPACE_THREAD_FIXTURE_PRELOAD_STORAGE_KEY)
  return {
    spaceCount: Option.getOrUndefined(decodeSpaceCount(params.get("spaces"))),
    stream: stream === null ? undefined : { every: parseEvery(stream.trim()) },
    preload:
      preload === null
        ? undefined
        : { messages: parseMessages(preload.trim()) },
  }
}

export interface SetupFixtureOptions {
  readonly localRuntimeIds?: ReadonlyArray<string> | undefined
  readonly state?: "pending" | undefined
  readonly home?: "outer" | undefined
  readonly codexSignIn?: "ambient" | "signed_out" | undefined
  readonly conversationPreview?: boolean
}

export const readSetupFixtureOptions = (source: {
  readonly search: string
  readonly storage?: Pick<Storage, "getItem"> | undefined
  readonly localRuntimeIds?: unknown
  readonly onboarding?: boolean
}): SetupFixtureOptions => {
  const query = new URLSearchParams(source.search)
  const localRuntimeIds = query.has("runtimes")
    ? query
        .get("runtimes")
        ?.split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    : source.localRuntimeIds
  const setup =
    query.get("setup") ??
    readStorage(source.storage, SETUP_FIXTURE_STORAGE_KEY) ??
    (source.onboarding ? "pending" : null)
  const home =
    query.get("home") ??
    readStorage(source.storage, SETUP_FIXTURE_HOME_STORAGE_KEY) ??
    (source.onboarding ? "outer" : null)
  const codex =
    query.get("codex") ??
    readStorage(source.storage, SETUP_FIXTURE_CODEX_STORAGE_KEY) ??
    (source.onboarding ? "signed-out" : null)
  return {
    localRuntimeIds:
      localRuntimeIds === undefined
        ? undefined
        : Schema.decodeUnknownSync(Schema.Array(Schema.String))(
            localRuntimeIds,
          ),
    state: setup?.trim() === "pending" ? "pending" : undefined,
    conversationPreview:
      source.onboarding === true && query.get("onboarding") !== "legacy",
    home: home?.trim() === "outer" ? "outer" : undefined,
    codexSignIn:
      codex === "signed-out"
        ? "signed_out"
        : codex === "ambient"
          ? "ambient"
          : undefined,
  }
}
