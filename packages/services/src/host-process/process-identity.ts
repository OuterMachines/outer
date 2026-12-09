import { BunFileSystem } from "@effect/platform-bun"
import { canonicalJson } from "@outer/utils/canonical-json"
import { placeError } from "#services/place/service"
import { darwinKernel } from "#services/host-process/kernel"
import { Effect, FileSystem, Schedule, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

export const HOST_PROCESS_KIND = "host-process.v2" as const

export const LocalProcessBirthIdentity = Schema.String.check(
  Schema.isPattern(/^(darwin:\d+:\d+|linux:[0-9a-f-]{36}:\d+)$/u),
)

export const LocalProcessRecoveryHandle = Schema.Struct({
  kind: Schema.Literal(HOST_PROCESS_KIND),
  processId: Schema.Int.check(Schema.isGreaterThan(1)),
  birthIdentity: LocalProcessBirthIdentity,
  launchFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
  ),
})

export type LocalProcessRecoveryHandle = typeof LocalProcessRecoveryHandle.Type

const digestText = (text: string) =>
  Crypto.Crypto.use((crypto) =>
    crypto.digest("SHA-256", new TextEncoder().encode(text)),
  ).pipe(
    Effect.map((bytes) => `sha256:${Hex.encode(bytes)}` as const),
    Effect.mapError((cause) =>
      placeError({
        code: "validation_failed",
        message: "A host-process digest could not be computed.",
        cause,
      }),
    ),
    Effect.provide(NodeCrypto.layer),
  )

export type HostProcessFingerprintValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<HostProcessFingerprintValue>
  | { readonly [key: string]: HostProcessFingerprintValue }

export const hostProcessFingerprint = (value: HostProcessFingerprintValue) =>
  digestText(canonicalJson(value))

const observationFailure = (cause: unknown) =>
  placeError({
    code: "validation_failed",
    message: "The kernel process birth identity could not be verified.",
    cause,
  })

const processExists = (processId: number) =>
  Effect.try({
    try: () => {
      try {
        process.kill(processId, 0)
        return true
      } catch (cause) {
        if (Schema.is(Schema.Struct({ code: Schema.Literal("ESRCH") }))(cause))
          return false
        throw cause
      }
    },
    catch: observationFailure,
  })

const observeDarwinBirth = (processId: number) =>
  Effect.gen(function* () {
    const record = (yield* darwinKernel.pipe(
      Effect.mapError(observationFailure),
    )).record(processId)
    if (record.kind === "incomplete") {
      if (!(yield* processExists(processId))) return null
      return yield* Effect.fail(
        observationFailure(
          `Incomplete proc_bsdinfo record: ${record.written} bytes for process ${processId}`,
        ),
      )
    }
    if (record.processId !== processId)
      return yield* Effect.fail(
        observationFailure("Substituted proc_bsdinfo process"),
      )
    if (record.zombie) return null
    return `darwin:${record.startSeconds}:${record.startMicroseconds}`
  }).pipe(Effect.retry({ times: 5, schedule: Schedule.spaced("10 millis") }))

export const linuxProcessBirthIdentity = (
  processId: number,
  stat: string,
  bootId: string,
) =>
  Effect.gen(function* () {
    const close = stat.lastIndexOf(")")
    const fields = stat
      .slice(close + 2)
      .trim()
      .split(/\s+/u)
    if (!stat.startsWith(`${processId} (`) || close < 0 || fields.length < 20)
      return yield* Effect.fail(observationFailure("Malformed process stat"))
    if (fields[0] === "Z" || fields[0] === "X") return null
    return yield* Schema.decodeUnknownEffect(LocalProcessBirthIdentity)(
      `linux:${bootId.trim()}:${fields[19]}`,
    ).pipe(Effect.mapError(observationFailure))
  })

const observeLinuxBirth = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const stat = yield* fs
      .readFileString(`/proc/${processId}/stat`)
      .pipe(
        Effect.catch((cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : Effect.fail(observationFailure(cause)),
        ),
      )
    if (stat === null) return null
    const bootId = yield* fs
      .readFileString("/proc/sys/kernel/random/boot_id")
      .pipe(Effect.mapError(observationFailure))
    return yield* linuxProcessBirthIdentity(processId, stat, bootId)
  }).pipe(Effect.provide(BunFileSystem.layer))

export const observeLocalProcessBirth = (processId: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.fail(observationFailure("Unsafe process identifier"))
    if (process.platform === "darwin") return observeDarwinBirth(processId)
    if (process.platform === "linux") return observeLinuxBirth(processId)
    return Effect.fail(
      observationFailure("Unsupported process identity backend"),
    )
  })

export type LocalProcessBirthObserver = typeof observeLocalProcessBirth

const observeLinuxSession = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const stat = yield* fs
      .readFileString(`/proc/${processId}/stat`)
      .pipe(Effect.orElseSucceed(() => ""))
    const fields = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/u)
    const session = Number(fields[3])
    return stat.startsWith(`${processId} (`) && Number.isSafeInteger(session)
      ? session
      : null
  }).pipe(Effect.provide(BunFileSystem.layer))

export const observeLocalProcessSession = (processId: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.succeed(null)
    if (process.platform === "darwin")
      return darwinKernel.pipe(
        Effect.map((kernel) => kernel.session(processId)),
        Effect.orElseSucceed(() => null),
      )
    if (process.platform === "linux") return observeLinuxSession(processId)
    return Effect.succeed(null)
  })

export const signalLocalProcess = (
  processId: number,
  signal: "SIGTERM" | "SIGKILL",
) =>
  Effect.try({
    try: () => {
      try {
        process.kill(processId, signal)
      } catch (cause) {
        if (!Schema.is(Schema.Struct({ code: Schema.Literal("ESRCH") }))(cause))
          throw cause
      }
    },
    catch: (cause) =>
      placeError({
        code: "shutdown",
        message: "The verified local process could not be terminated.",
        cause,
      }),
  })

export const terminateObservedLocalProcess = (input: {
  readonly processId: number
  readonly birthIdentity: string
  readonly observeBirth?: LocalProcessBirthObserver
  readonly signal?: typeof signalLocalProcess
}) =>
  Effect.gen(function* () {
    if (
      input.processId === process.pid ||
      !Number.isSafeInteger(input.processId) ||
      input.processId <= 1
    )
      return yield* Effect.fail(observationFailure("Unsafe process identity"))
    const observe = input.observeBirth ?? observeLocalProcessBirth
    const signal = input.signal ?? signalLocalProcess
    const matches = observe(input.processId).pipe(
      Effect.flatMap((identity) => {
        if (identity === null) return Effect.succeed(false)
        if (identity !== input.birthIdentity)
          return Effect.fail(
            observationFailure("The process identifier has been reused"),
          )
        return Effect.succeed(true)
      }),
    )
    const awaitExit = Effect.gen(function* () {
      while (yield* matches) yield* Effect.sleep("10 millis")
    })
    if (yield* matches) {
      yield* signal(input.processId, "SIGTERM")
      const exited = yield* awaitExit.pipe(
        Effect.as(true),
        Effect.timeoutOrElse({
          duration: "250 millis",
          orElse: () => Effect.succeed(false),
        }),
      )
      if (!exited) {
        if (yield* matches) yield* signal(input.processId, "SIGKILL")
        yield* awaitExit.pipe(
          Effect.timeoutOrElse({
            duration: "5 seconds",
            orElse: () =>
              Effect.fail(
                placeError({
                  code: "shutdown",
                  message:
                    "The local process remains alive after bounded recovery.",
                }),
              ),
          }),
        )
      }
    }
    return yield* Effect.void
  })
