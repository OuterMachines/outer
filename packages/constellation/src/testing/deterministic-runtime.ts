import {
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  PlatformError,
  Random,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { TestClock } from "effect/testing"
import * as Crypto from "@outer/utils/crypto"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const DeterministicSeedSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(Number.MIN_SAFE_INTEGER),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
export type DeterministicSeed = Schema.Schema.Type<
  typeof DeterministicSeedSchema
>

export const DeterministicTestingOptionsSchema = Schema.Struct({
  version: Schema.Literal(1),
  seed: DeterministicSeedSchema,
  initialTimeMillis: NonNegativeSafeIntegerSchema,
  maxEventCount: PositiveSafeIntegerSchema,
  maxBatchSize: PositiveSafeIntegerSchema,
}).check(
  Schema.makeFilter((options) =>
    options.maxBatchSize <= options.maxEventCount
      ? undefined
      : "maxBatchSize must not exceed maxEventCount",
  ),
)
export type DeterministicTestingOptions = Schema.Schema.Type<
  typeof DeterministicTestingOptionsSchema
>

export const DeterministicUuidSchema = Schema.String.check(
  Schema.isPattern(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  ),
)
export type DeterministicUuid = Schema.Schema.Type<
  typeof DeterministicUuidSchema
>

export const DeterministicRuntimeCensusSchema = Schema.Struct({
  runsStarted: NonNegativeSafeIntegerSchema,
  runsFinished: NonNegativeSafeIntegerSchema,
  activeRuns: NonNegativeSafeIntegerSchema,
  streamsOpened: NonNegativeSafeIntegerSchema,
  streamsClosed: NonNegativeSafeIntegerSchema,
  activeStreams: NonNegativeSafeIntegerSchema,
})
export type DeterministicRuntimeCensus = Schema.Schema.Type<
  typeof DeterministicRuntimeCensusSchema
>

export interface DeterministicTestingControl {
  readonly advanceTimeByMillis: (millis: number) => Effect.Effect<void>
  readonly controlledStream: <A>(
    events: ReadonlyArray<A>,
  ) => Effect.Effect<Stream.Stream<A>>
  readonly census: Effect.Effect<DeterministicRuntimeCensus>
}

export class DeterministicTestingRuntime extends Context.Service<
  DeterministicTestingRuntime,
  {
    readonly run: <A, E, R>(
      run: (control: DeterministicTestingControl) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, Exclude<R, Crypto.Crypto>>
  }
>()("@outer/constellation/testing/DeterministicTestingRuntime") {}

class DeterministicRuntimeCounterExhaustedDefect {
  readonly _tag = "DeterministicRuntimeCounterExhaustedDefect"

  constructor(readonly counter: keyof DeterministicRuntimeCensus) {}
}

class DeterministicRuntimeCensusViolationDefect {
  readonly _tag = "DeterministicRuntimeCensusViolationDefect"
}

class DeterministicRuntimeInputDefect {
  readonly _tag = "DeterministicRuntimeInputDefect"

  constructor(readonly field: "advanceTimeByMillis" | "events") {}
}

const decodeOptions = Schema.decodeUnknownSync(
  DeterministicTestingOptionsSchema,
  { onExcessProperty: "error" },
)
const decodeCensus = Schema.decodeUnknownSync(
  DeterministicRuntimeCensusSchema,
  { onExcessProperty: "error" },
)
const decodeAdvanceMillis = Schema.decodeUnknownSync(
  NonNegativeSafeIntegerSchema,
)

const initialCensus: DeterministicRuntimeCensus = {
  runsStarted: 0,
  runsFinished: 0,
  activeRuns: 0,
  streamsOpened: 0,
  streamsClosed: 0,
  activeStreams: 0,
}

const incrementCounter = (
  census: DeterministicRuntimeCensus,
  counter: keyof DeterministicRuntimeCensus,
): DeterministicRuntimeCensus => {
  const current = census[counter]
  if (current === Number.MAX_SAFE_INTEGER) {
    throw new DeterministicRuntimeCounterExhaustedDefect(counter)
  }
  return { ...census, [counter]: current + 1 }
}

const validateCensus = (
  encoded: DeterministicRuntimeCensus,
): DeterministicRuntimeCensus => {
  const census = decodeCensus(encoded)
  if (
    census.runsStarted !== census.runsFinished + census.activeRuns ||
    census.streamsOpened !== census.streamsClosed + census.activeStreams
  ) {
    throw new DeterministicRuntimeCensusViolationDefect()
  }
  return census
}

const transitionCensus = (
  census: Ref.Ref<DeterministicRuntimeCensus>,
  update: (current: DeterministicRuntimeCensus) => DeterministicRuntimeCensus,
): Effect.Effect<void> =>
  Ref.update(census, (current) => validateCensus(update(current)))

const startRun = (census: Ref.Ref<DeterministicRuntimeCensus>) =>
  transitionCensus(census, (current) =>
    incrementCounter(incrementCounter(current, "runsStarted"), "activeRuns"),
  )

const finishRun = (census: Ref.Ref<DeterministicRuntimeCensus>) =>
  transitionCensus(census, (current) => {
    if (current.activeRuns === 0) {
      throw new DeterministicRuntimeCensusViolationDefect()
    }
    return incrementCounter(
      { ...current, activeRuns: current.activeRuns - 1 },
      "runsFinished",
    )
  })

const openStream = (census: Ref.Ref<DeterministicRuntimeCensus>) =>
  transitionCensus(census, (current) =>
    incrementCounter(
      incrementCounter(current, "streamsOpened"),
      "activeStreams",
    ),
  )

const closeStream = (census: Ref.Ref<DeterministicRuntimeCensus>) =>
  transitionCensus(census, (current) => {
    if (current.activeStreams === 0) {
      throw new DeterministicRuntimeCensusViolationDefect()
    }
    return incrementCounter(
      { ...current, activeStreams: current.activeStreams - 1 },
      "streamsClosed",
    )
  })

const readCensus = (
  census: Ref.Ref<DeterministicRuntimeCensus>,
): Effect.Effect<DeterministicRuntimeCensus> =>
  Ref.get(census).pipe(Effect.map(validateCensus))

const preserveExitWithCleanup = <A, E>(
  body: Exit.Exit<A, E>,
  cleanup: Exit.Exit<void>,
): Effect.Effect<A, E> => {
  if (Exit.isFailure(body)) {
    return Exit.isFailure(cleanup)
      ? Effect.failCause(Cause.combine(body.cause, cleanup.cause))
      : Effect.failCause(body.cause)
  }
  return Exit.isFailure(cleanup)
    ? Effect.failCause(cleanup.cause)
    : Effect.succeed(body.value)
}

const preserveExitWithTwoCleanups = <A, E>(
  body: Exit.Exit<A, E>,
  firstCleanup: Exit.Exit<void>,
  secondCleanup: Exit.Exit<void>,
): Effect.Effect<A, E> => {
  const first = Exit.isFailure(firstCleanup) ? firstCleanup : secondCleanup
  if (Exit.isFailure(firstCleanup) && Exit.isFailure(secondCleanup)) {
    return preserveExitWithCleanup(
      body,
      Exit.failCause(Cause.combine(firstCleanup.cause, secondCleanup.cause)),
    )
  }
  return preserveExitWithCleanup(body, first)
}

const foldSeedToWord = (seed: DeterministicSeed): number => {
  const magnitude = Math.abs(seed)
  const low = magnitude >>> 0
  const high = Math.floor(magnitude / 0x1_0000_0000) >>> 0
  const signSalt = seed < 0 ? 0x9e_37_79_b9 : 0
  return (
    (Math.imul(low, 0x85_eb_ca_6b) ^
      Math.imul(high, 0xc2_b2_ae_35) ^
      signSalt) >>>
    0
  )
}

const makeSeededWordSource = (seed: DeterministicSeed): (() => number) => {
  let state = foldSeedToWord(seed)
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0
    let word = state
    word = Math.imul(word ^ (word >>> 15), word | 1)
    word = (word + Math.imul(word ^ (word >>> 7), word | 61)) ^ word
    return (word ^ (word >>> 14)) >>> 0
  }
}

const makeDeterministicCrypto = (seed: DeterministicSeed): Crypto.Crypto => {
  const nextWord = makeSeededWordSource(seed)
  return Crypto.make({
    randomBytes: (size) => {
      const bytes = new Uint8Array(size)
      for (let offset = 0; offset < size; offset += 4) {
        const word = nextWord()
        const limit = Math.min(4, size - offset)
        for (let index = 0; index < limit; index += 1) {
          bytes[offset + index] = (word >>> (index * 8)) & 0xff
        }
      }
      return bytes
    },
    digest: (_algorithm, _data) =>
      Effect.fail(
        PlatformError.systemError({
          _tag: "Unknown",
          module: "Crypto",
          method: "digest",
          description:
            "The deterministic testing runtime owns seeded randomness and UUID allocation only; a scenario needing digests must provide its own Crypto service inside the run.",
        }),
      ),
  })
}

const makeControlledStream = <A>(options: {
  readonly census: Ref.Ref<DeterministicRuntimeCensus>
  readonly events: ReadonlyArray<A>
  readonly maxBatchSize: number
}): Stream.Stream<A> =>
  Stream.unwrap(
    Effect.acquireRelease(openStream(options.census), () =>
      closeStream(options.census),
    ).pipe(
      Effect.map(() =>
        Stream.paginate(0, (offset) =>
          Effect.sync(() => {
            const end = Math.min(
              offset + options.maxBatchSize,
              options.events.length,
            )
            const batch = options.events.slice(offset, end)
            return [
              batch,
              end < options.events.length
                ? Option.some(end)
                : Option.none<number>(),
            ] as const
          }),
        ),
      ),
    ),
  )

const makeRuntime = (
  options: DeterministicTestingOptions,
): Effect.Effect<Context.Service.Shape<typeof DeterministicTestingRuntime>> =>
  Effect.gen(function* () {
    const census = yield* Ref.make(initialCensus)
    const runPermit = yield* Semaphore.make(1)

    const control: DeterministicTestingControl = {
      advanceTimeByMillis: (encodedMillis) =>
        Effect.gen(function* () {
          const millis = yield* Effect.sync(() => {
            try {
              return decodeAdvanceMillis(encodedMillis)
            } catch {
              throw new DeterministicRuntimeInputDefect("advanceTimeByMillis")
            }
          })
          yield* TestClock.adjust(Duration.millis(millis))
        }),
      controlledStream: (events) =>
        Effect.sync(() => {
          if (events.length > options.maxEventCount) {
            throw new DeterministicRuntimeInputDefect("events")
          }
          return makeControlledStream({
            census,
            events: Array.from(events),
            maxBatchSize: options.maxBatchSize,
          })
        }),
      census: readCensus(census),
    }

    const run: Context.Service.Shape<
      typeof DeterministicTestingRuntime
    >["run"] = (operation) =>
      Semaphore.withPermit(
        runPermit,
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* startRun(census)
            const childScope = yield* Scope.make("sequential")
            const bodyExit = yield* Effect.exit(
              Scope.provide(childScope)(
                restore(
                  Effect.provideService(
                    Effect.andThen(
                      TestClock.setTime(options.initialTimeMillis),
                      Effect.suspend(() => operation(control)),
                    ),
                    Crypto.Crypto,
                    makeDeterministicCrypto(options.seed),
                  ),
                ),
              ),
            )
            const closeExit = yield* Effect.exit(
              Scope.close(childScope, bodyExit),
            )
            const finishExit = yield* Effect.exit(finishRun(census))
            return yield* preserveExitWithTwoCleanups(
              bodyExit,
              closeExit,
              finishExit,
            )
          }),
        ).pipe(Random.withSeed(options.seed)),
      )

    return { run }
  })

export const makeDeterministicTestingLayer = (
  encodedOptions: Schema.Json,
): Layer.Layer<DeterministicTestingRuntime> =>
  Layer.effect(
    DeterministicTestingRuntime,
    Effect.gen(function* () {
      const options = yield* Effect.sync(() => decodeOptions(encodedOptions))
      return yield* makeRuntime(options)
    }),
  )

export const decodeSyntheticFixtureData = <
  Codec extends Schema.Codec<unknown, unknown>,
>(
  codec: Codec,
  encoded: unknown,
): Effect.Effect<Codec["Type"]> =>
  Effect.sync(() =>
    Schema.decodeUnknownSync(codec, { onExcessProperty: "error" })(encoded),
  )
