import {
  type UserThemeProfileId,
  UserThemeProfileIdSchema,
  validateThemeSelection,
} from "@outer/design-contract"
import { Effect, PubSub, Schema, Scope, Semaphore, Stream } from "effect"

import {
  type OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetSchema,
  type OuterClientAppearanceDocumentV1,
  OuterClientAppearanceDocumentV1Schema,
  type OuterClientAppearanceReadResult,
  type OuterClientLocalStateFailure,
  type OuterClientLocalStateHostService,
} from "#local-state-host"

const strictDecodeOptions = { onExcessProperty: "error" as const }
const appearanceDocumentByteLimit = 1_048_576
const fixtureUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

class InMemoryLocalStateFixtureDefect extends Error {
  readonly _tag = "InMemoryLocalStateFixtureDefect"
}

const failure = (
  operation: OuterClientLocalStateFailure["operation"],
  reason: OuterClientLocalStateFailure["reason"],
): OuterClientLocalStateFailure =>
  Object.freeze({
    version: 1,
    _tag: "local-state-host-failure",
    operation,
    reason,
    redacted: true,
  })

const absent = (): OuterClientAppearanceReadResult =>
  Object.freeze({ version: 1, _tag: "absent" })

const corrupt = (): OuterClientAppearanceReadResult =>
  Object.freeze({ version: 1, _tag: "corrupt", redacted: true })

interface PreparedAppearanceDocument {
  readonly document: OuterClientAppearanceDocumentV1
  readonly json: string
}

const AppearanceDocumentBoundaryInputSchema = Schema.Unknown
type AppearanceDocumentBoundaryInput = Schema.Schema.Type<
  typeof AppearanceDocumentBoundaryInputSchema
>

const encodedByteLength = (value: string) =>
  new TextEncoder().encode(value).length

const prepareDecodedDocument = (input: AppearanceDocumentBoundaryInput) =>
  Schema.decodeUnknownEffect(OuterClientAppearanceDocumentV1Schema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.flatMap((document) =>
      validateThemeSelection({
        library: document.themeLibrary,
        selection: document.themeSelection,
      }).pipe(Effect.as(document)),
    ),
    Effect.map((document) => {
      const encoded = Schema.encodeSync(OuterClientAppearanceDocumentV1Schema)(
        document,
      )
      const json = JSON.stringify({
        version: encoded.version,
        revision: encoded.revision,
        themeLibrary: encoded.themeLibrary,
        themeSelection: encoded.themeSelection,
        presentationPreferences: encoded.presentationPreferences,
      })
      return { document, json }
    }),
  )

const prepareWriteDocument = (
  input: OuterClientAppearanceDocumentV1,
): Effect.Effect<PreparedAppearanceDocument, OuterClientLocalStateFailure> =>
  prepareDecodedDocument(input).pipe(
    Effect.mapError(
      () =>
        new InMemoryLocalStateFixtureDefect(
          "The in-memory local-state fixture received an invalid appearance document.",
        ),
    ),
    Effect.orDie,
    Effect.flatMap((prepared) =>
      encodedByteLength(prepared.json) <= appearanceDocumentByteLimit
        ? Effect.succeed(prepared)
        : Effect.fail(failure("compare-and-set", "document-too-large")),
    ),
  )

const decodeStored = (
  raw: string | undefined,
): Effect.Effect<OuterClientAppearanceReadResult> => {
  if (raw === undefined) return Effect.succeed(absent())
  if (encodedByteLength(raw) > appearanceDocumentByteLimit) {
    return Effect.succeed(corrupt())
  }
  return Effect.try({
    try: (): AppearanceDocumentBoundaryInput => JSON.parse(raw),
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap(prepareDecodedDocument),
    Effect.match({
      onFailure: () => corrupt(),
      onSuccess: (prepared): OuterClientAppearanceReadResult =>
        prepared.json === raw
          ? Object.freeze({
              version: 1,
              _tag: "present",
              document: prepared.document,
            })
          : corrupt(),
    }),
  )
}

const decodeFixtureUuids = (
  uuids: ReadonlyArray<string>,
): ReadonlyArray<UserThemeProfileId> => {
  if (
    new Set(uuids).size !== uuids.length ||
    uuids.some((uuid) => !fixtureUuidPattern.test(uuid))
  ) {
    throw new InMemoryLocalStateFixtureDefect(
      "The in-memory local-state fixture requires a unique lowercase UUID-v4 roster.",
    )
  }
  return uuids.map((uuid) =>
    Schema.decodeUnknownSync(
      UserThemeProfileIdSchema,
      strictDecodeOptions,
    )(`user_${uuid}`),
  )
}

interface InMemoryOuterClientLocalStateHostOptions {
  readonly uuids: ReadonlyArray<string>
  readonly initialAppearanceJson?: string
}

export const makeInMemoryOuterClientLocalStateHost = (
  options: InMemoryOuterClientLocalStateHostOptions,
): Effect.Effect<OuterClientLocalStateHostService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fixtureIds = yield* Effect.sync(() =>
      decodeFixtureUuids(options.uuids),
    )
    const changes = yield* PubSub.unbounded<OuterClientAppearanceReadResult>({
      replay: 1,
    })
    const permit = yield* Semaphore.make(1)
    let raw = options.initialAppearanceJson
    let uuidIndex = 0
    let open = true

    const requireOpen = (
      operation: OuterClientLocalStateFailure["operation"],
    ): Effect.Effect<void, OuterClientLocalStateFailure> =>
      Effect.suspend(() =>
        open ? Effect.void : Effect.fail(failure(operation, "unavailable")),
      )

    const publish = (value: OuterClientAppearanceReadResult) =>
      PubSub.publish(changes, value).pipe(
        Effect.flatMap((published) =>
          published
            ? Effect.void
            : Effect.die(
                new InMemoryLocalStateFixtureDefect(
                  "The in-memory local-state change source closed during a serialized commit.",
                ),
              ),
        ),
      )

    yield* publish(yield* decodeStored(raw))
    yield* Effect.addFinalizer(() =>
      permit.withPermit(
        Effect.sync(() => {
          open = false
        }).pipe(Effect.andThen(PubSub.shutdown(changes))),
      ),
    )

    const readAppearance = permit.withPermit(
      requireOpen("read").pipe(
        Effect.andThen(Effect.suspend(() => decodeStored(raw))),
      ),
    )

    const compareAndSetAppearance = (
      input: OuterClientAppearanceCompareAndSet,
    ) =>
      permit.withPermit(
        Effect.gen(function* () {
          yield* requireOpen("compare-and-set")
          const decodedInput = yield* Schema.decodeUnknownEffect(
            OuterClientAppearanceCompareAndSetSchema,
            strictDecodeOptions,
          )(input).pipe(
            Effect.mapError(
              () =>
                new InMemoryLocalStateFixtureDefect(
                  "The in-memory local-state fixture received an invalid compare-and-set input.",
                ),
            ),
            Effect.orDie,
          )
          const expected =
            decodedInput.expected._tag === "absent"
              ? undefined
              : yield* prepareWriteDocument(decodedInput.expected.document)
          if (
            (expected === undefined && raw !== undefined) ||
            (expected !== undefined && expected.json !== raw)
          ) {
            return {
              version: 1 as const,
              _tag: "conflict" as const,
              redacted: true as const,
            }
          }
          if (
            expected !== undefined &&
            expected.document.revision === Number.MAX_SAFE_INTEGER
          ) {
            return yield* Effect.fail(
              failure("compare-and-set", "revision-exhausted"),
            )
          }
          const requiredRevision =
            expected === undefined ? 1 : expected.document.revision + 1
          if (decodedInput.next.revision !== requiredRevision) {
            return {
              version: 1 as const,
              _tag: "conflict" as const,
              redacted: true as const,
            }
          }
          const next = yield* prepareWriteDocument(decodedInput.next)
          const result = Object.freeze({
            version: 1 as const,
            _tag: "present" as const,
            document: next.document,
          })
          yield* Effect.uninterruptible(
            Effect.sync(() => {
              raw = next.json
            }).pipe(Effect.andThen(publish(result))),
          )
          return Object.freeze({
            version: 1 as const,
            _tag: "committed" as const,
            document: next.document,
          })
        }),
      )

    const resetCorruptAppearance = permit.withPermit(
      Effect.gen(function* () {
        yield* requireOpen("reset-corrupt")
        const current = yield* decodeStored(raw)
        if (current._tag !== "corrupt") {
          return Object.freeze({
            version: 1 as const,
            _tag: "conflict" as const,
            redacted: true as const,
          })
        }
        yield* Effect.uninterruptible(
          Effect.sync(() => {
            raw = undefined
          }).pipe(Effect.andThen(publish(absent()))),
        )
        return Object.freeze({ version: 1 as const, _tag: "reset" as const })
      }),
    )

    const allocateThemeProfileId = permit.withPermit(
      Effect.gen(function* () {
        yield* requireOpen("allocate-profile-id")
        const next = fixtureIds[uuidIndex]
        if (next === undefined) {
          return yield* Effect.fail(
            failure("allocate-profile-id", "uuid-unavailable"),
          )
        }
        uuidIndex += 1
        return next
      }),
    )

    return Object.freeze({
      readAppearance,
      compareAndSetAppearance,
      appearanceChanges: Stream.fromPubSub(changes),
      resetCorruptAppearance,
      allocateThemeProfileId,
    })
  })
