import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
  type UserThemeProfileId,
  UserThemeProfileIdSchema,
  validateThemeSelection,
} from "@outer/design-contract"
import {
  type OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetSchema,
  type OuterClientAppearanceDocumentV1,
  OuterClientAppearanceDocumentV1Schema,
  type OuterClientAppearanceReadResult,
  type OuterClientLocalStateFailure,
  type OuterClientLocalStateHostService,
} from "@outer/client/local-state-host"
import {
  type DesktopClientAppearanceChange,
  type DesktopClientAppearanceSnapshot,
} from "@outer/client/desktop-shell-contract"
import {
  Cause,
  Effect,
  Exit,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as PlatformError from "effect/PlatformError"

const appearanceSlot = "outer.client.appearance.v1"
const appearanceDocumentByteLimit = 1_048_576
const strictDecodeOptions = { onExcessProperty: "error" as const }
const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const PhysicalFailureSchema = Schema.Struct({ code: Schema.String })

interface PreparedAppearanceDocument {
  readonly document: OuterClientAppearanceDocumentV1
  readonly bytes: Uint8Array
  readonly json: string
}

export interface DesktopClientLocalStateHostApi {
  readonly host: OuterClientLocalStateHostService
  readonly snapshot: Effect.Effect<
    DesktopClientAppearanceSnapshot,
    OuterClientLocalStateFailure
  >
  readonly changes: Stream.Stream<
    DesktopClientAppearanceChange,
    OuterClientLocalStateFailure
  >
}

class DesktopClientLocalStateHostDefect extends Error {
  readonly _tag = "DesktopClientLocalStateHostDefect"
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

const defaultAppearanceDocument: OuterClientAppearanceDocumentV1 = {
  version: 1,
  revision: 1,
  themeLibrary: EMPTY_THEME_LIBRARY,
  themeSelection: DEFAULT_THEME_SELECTION,
  presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
}

export const ensureDesktopClientDefaultAppearance = (
  localState: DesktopClientLocalStateHostApi,
) =>
  Effect.gen(function* () {
    const current = yield* localState.host.readAppearance
    if (current._tag !== "absent") return current
    const committed = yield* localState.host.compareAndSetAppearance({
      version: 1,
      expected: current,
      next: defaultAppearanceDocument,
    })
    if (committed._tag === "committed") {
      return Object.freeze({
        version: 1 as const,
        _tag: "present" as const,
        document: committed.document,
      })
    }
    return yield* localState.host.readAppearance
  })

const prepareDecodedDocument = (input: unknown) =>
  Schema.decodeUnknownEffect(
    OuterClientAppearanceDocumentV1Schema,
    strictDecodeOptions,
  )(input).pipe(
    Effect.flatMap((document) =>
      validateThemeSelection({
        library: document.themeLibrary,
        selection: document.themeSelection,
      }).pipe(Effect.as(document)),
    ),
    Effect.map((document): PreparedAppearanceDocument => {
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
      return { document, json, bytes: new TextEncoder().encode(json) }
    }),
  )

const decodeStored = (
  raw: string | null,
): Effect.Effect<OuterClientAppearanceReadResult> => {
  if (raw === null) return Effect.succeed(absent())
  if (new TextEncoder().encode(raw).length > appearanceDocumentByteLimit) {
    return Effect.succeed(corrupt())
  }
  return Effect.try({
    try: () => JSON.parse(raw),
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

const prepareOperationDocument = (input: OuterClientAppearanceDocumentV1) =>
  prepareDecodedDocument(input).pipe(
    Effect.mapError(
      () =>
        new DesktopClientLocalStateHostDefect(
          "The Desktop local-state host received an invalid appearance document.",
        ),
    ),
    Effect.orDie,
    Effect.flatMap((prepared) =>
      prepared.bytes.length <= appearanceDocumentByteLimit
        ? Effect.succeed(prepared)
        : Effect.fail(failure("compare-and-set", "document-too-large")),
    ),
  )

export const makeDesktopClientLocalStateHost = (input: {
  readonly rootDirectory: string
  readonly randomUuid?: () => string
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const permit = yield* Semaphore.make(1)
    const subscribers = new Set<Queue.Queue<DesktopClientAppearanceChange>>()
    const retainedCauses: Array<unknown> = []
    const slotPath = path.join(input.rootDirectory, appearanceSlot)
    const temporaryPath = path.join(
      input.rootDirectory,
      `.${appearanceSlot}.temporary`,
    )
    let open = true
    let sequence = 0

    const retain = (cause: unknown) => retainedCauses.push(cause)
    const mapPhysicalFailure = (
      operation: OuterClientLocalStateFailure["operation"],
      cause: unknown,
    ) => {
      retain(cause)
      if (cause instanceof PlatformError.PlatformError) {
        if (cause.reason._tag === "PermissionDenied") {
          return failure(operation, "permission-denied")
        }
        const physicalCause = Schema.decodeUnknownOption(PhysicalFailureSchema)(
          cause.reason.cause,
        )
        if (
          Option.isSome(physicalCause) &&
          (physicalCause.value.code === "ENOSPC" ||
            physicalCause.value.code === "EDQUOT")
        ) {
          return failure(operation, "quota-exceeded")
        }
      }
      return failure(operation, "io-failed")
    }

    const readRaw = (
      operation: OuterClientLocalStateFailure["operation"],
    ): Effect.Effect<string | null, OuterClientLocalStateFailure> =>
      Effect.gen(function* () {
        if (!open) return yield* Effect.fail(failure(operation, "unavailable"))
        if (!(yield* fileSystem.exists(slotPath))) return null
        return yield* fileSystem.readFileString(slotPath)
      }).pipe(Effect.mapError((cause) => mapPhysicalFailure(operation, cause)))

    const syncDirectory = Effect.scoped(
      fileSystem
        .open(input.rootDirectory, { flag: "r" })
        .pipe(Effect.flatMap((directory) => directory.sync)),
    )

    const prepareTemporary = (
      bytes: Uint8Array,
    ): Effect.Effect<void, OuterClientLocalStateFailure> =>
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(input.rootDirectory, {
          recursive: true,
        })
        yield* Effect.scoped(
          fileSystem
            .open(temporaryPath, { flag: "w" })
            .pipe(
              Effect.flatMap((file) =>
                file.writeAll(bytes).pipe(Effect.andThen(file.sync)),
              ),
            ),
        )
      }).pipe(
        Effect.mapError((cause) =>
          mapPhysicalFailure("compare-and-set", cause),
        ),
      )

    const publish = (value: OuterClientAppearanceReadResult) =>
      Effect.sync(() => {
        sequence += 1
        const change = Object.freeze({
          version: 1 as const,
          _tag: "change" as const,
          sequence,
          value,
        })
        for (const subscriber of subscribers) {
          if (!Queue.offerUnsafe(subscriber, change)) {
            retain(
              new DesktopClientLocalStateHostDefect(
                "A Desktop local-state subscriber closed while registered.",
              ),
            )
          }
        }
      })

    const ensurePublicationAvailable = (
      operation: OuterClientLocalStateFailure["operation"],
    ) =>
      sequence === Number.MAX_SAFE_INTEGER
        ? Effect.fail(failure(operation, "revision-exhausted"))
        : Effect.void

    const retainDirectorySync = syncDirectory.pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => retainedCauses.push(cause)),
      ),
    )

    const commitReplacement = (
      prepared: PreparedAppearanceDocument,
      value: OuterClientAppearanceReadResult,
    ) =>
      ensurePublicationAvailable("compare-and-set").pipe(
        Effect.andThen(prepareTemporary(prepared.bytes)),
        Effect.andThen(
          Effect.uninterruptible(
            fileSystem.rename(temporaryPath, slotPath).pipe(
              Effect.mapError((cause) =>
                mapPhysicalFailure("compare-and-set", cause),
              ),
              Effect.andThen(retainDirectorySync),
              Effect.andThen(publish(value)),
            ),
          ),
        ),
        Effect.ensuring(
          fileSystem.remove(temporaryPath, { force: true }).pipe(Effect.ignore),
        ),
      )

    const commitRemoval = (value: OuterClientAppearanceReadResult) =>
      ensurePublicationAvailable("reset-corrupt").pipe(
        Effect.andThen(
          Effect.uninterruptible(
            fileSystem.remove(slotPath).pipe(
              Effect.mapError((cause) =>
                mapPhysicalFailure("reset-corrupt", cause),
              ),
              Effect.andThen(retainDirectorySync),
              Effect.andThen(publish(value)),
            ),
          ),
        ),
      )

    const readAppearance = permit.withPermit(
      readRaw("read").pipe(Effect.flatMap(decodeStored)),
    )

    const compareAndSetAppearance = (
      inputValue: OuterClientAppearanceCompareAndSet,
    ) =>
      permit.withPermit(
        Effect.gen(function* () {
          const decodedInput = yield* Schema.decodeUnknownEffect(
            OuterClientAppearanceCompareAndSetSchema,
            strictDecodeOptions,
          )(inputValue).pipe(
            Effect.mapError(
              () =>
                new DesktopClientLocalStateHostDefect(
                  "The Desktop local-state host received invalid compare-and-set input.",
                ),
            ),
            Effect.orDie,
          )
          const expected =
            decodedInput.expected._tag === "absent"
              ? undefined
              : yield* prepareOperationDocument(decodedInput.expected.document)
          if (expected?.document.revision === Number.MAX_SAFE_INTEGER) {
            return yield* Effect.fail(
              failure("compare-and-set", "revision-exhausted"),
            )
          }
          const requiredRevision =
            expected === undefined ? 1 : expected.document.revision + 1
          if (decodedInput.next.revision !== requiredRevision) {
            return Object.freeze({
              version: 1 as const,
              _tag: "conflict" as const,
              redacted: true as const,
            })
          }
          const next = yield* prepareOperationDocument(decodedInput.next)
          const current = yield* readRaw("compare-and-set")
          if (
            (expected === undefined && current !== null) ||
            (expected !== undefined && current !== expected.json)
          ) {
            return Object.freeze({
              version: 1 as const,
              _tag: "conflict" as const,
              redacted: true as const,
            })
          }
          yield* commitReplacement(
            next,
            Object.freeze({
              version: 1,
              _tag: "present",
              document: next.document,
            }),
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
        const raw = yield* readRaw("reset-corrupt")
        const current = yield* decodeStored(raw)
        if (current._tag !== "corrupt") {
          return Object.freeze({
            version: 1 as const,
            _tag: "conflict" as const,
            redacted: true as const,
          })
        }
        if ((yield* readRaw("reset-corrupt")) !== raw) {
          return Object.freeze({
            version: 1 as const,
            _tag: "conflict" as const,
            redacted: true as const,
          })
        }
        yield* commitRemoval(absent())
        return Object.freeze({ version: 1 as const, _tag: "reset" as const })
      }),
    )

    const allocateThemeProfileId = permit.withPermit(
      Effect.try({
        try: () => {
          if (!open) throw new DesktopClientLocalStateHostDefect("closed")
          const uuid = (input.randomUuid ?? (() => crypto.randomUUID()))()
          if (!uuidV4Pattern.test(uuid)) {
            throw new DesktopClientLocalStateHostDefect(
              "The Desktop UUID owner returned a noncanonical UUID-v4.",
            )
          }
          return Schema.decodeUnknownSync(UserThemeProfileIdSchema)(
            `user_${uuid}`,
          )
        },
        catch: (cause) => {
          retain(cause)
          return failure("allocate-profile-id", "uuid-unavailable")
        },
      }) satisfies Effect.Effect<
        UserThemeProfileId,
        OuterClientLocalStateFailure
      >,
    )

    const snapshot = permit.withPermit(
      readRaw("changes").pipe(
        Effect.flatMap(decodeStored),
        Effect.map((value) =>
          Object.freeze({ version: 1 as const, sequence, value }),
        ),
      ),
    )

    const subscribe = Effect.acquireRelease(
      Queue.unbounded<DesktopClientAppearanceChange>().pipe(
        Effect.tap((queue) =>
          permit.withPermit(Effect.sync(() => subscribers.add(queue))),
        ),
      ),
      (queue) =>
        permit.withPermit(
          Effect.sync(() => subscribers.delete(queue)).pipe(
            Effect.andThen(Queue.shutdown(queue)),
          ),
        ),
    )

    const changes = Stream.unwrap(
      subscribe.pipe(
        Effect.map((queue) =>
          Stream.fromQueue(queue).pipe(
            Stream.concat(Stream.fail(failure("changes", "source-completed"))),
          ),
        ),
      ),
    )

    yield* Effect.addFinalizer((exit) =>
      Effect.uninterruptible(
        permit.withPermit(
          Effect.gen(function* () {
            open = false
            if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
              retainedCauses.push(exit.cause)
            }
            for (const subscriber of subscribers)
              yield* Queue.shutdown(subscriber)
            subscribers.clear()
            yield* fileSystem
              .remove(temporaryPath, { force: true })
              .pipe(Effect.ignore)
            retainedCauses.length = 0
          }),
        ),
      ),
    )

    return Object.freeze({
      host: Object.freeze({
        readAppearance,
        compareAndSetAppearance,
        appearanceChanges: Stream.unwrap(
          Effect.gen(function* () {
            const queue = yield* subscribe
            const initial = yield* snapshot
            return Stream.concat(
              Stream.succeed(initial.value),
              Stream.fromQueue(queue).pipe(
                Stream.filter((change) => change.sequence > initial.sequence),
                Stream.map((change) => change.value),
                Stream.concat(
                  Stream.fail(failure("changes", "source-completed")),
                ),
              ),
            )
          }),
        ),
        resetCorruptAppearance,
        allocateThemeProfileId,
      }),
      snapshot,
      changes,
    }) satisfies DesktopClientLocalStateHostApi
  })
