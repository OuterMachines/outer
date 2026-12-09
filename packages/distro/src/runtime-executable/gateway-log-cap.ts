import { Effect, Option, Ref, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import type { File } from "effect/FileSystem"

const GATEWAY_LOG_CAP_MEGABYTES = 64
const GATEWAY_LOG_BYTE_CAP = GATEWAY_LOG_CAP_MEGABYTES * 1024 * 1024
const GATEWAY_OUTPUT_DESCRIPTORS = ["/dev/fd/1", "/dev/fd/2"] as const

const isSameRegularFile = (left: File.Info, right: File.Info) =>
  left.type === "File" &&
  right.type === "File" &&
  Option.isSome(left.ino) &&
  Option.isSome(right.ino) &&
  left.ino.value === right.ino.value

const gatewayOutputIsWrittenTo = (logPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const log = yield* Effect.option(fileSystem.stat(logPath))
    if (Option.isNone(log)) return false
    for (const descriptor of GATEWAY_OUTPUT_DESCRIPTORS) {
      const output = yield* Effect.option(fileSystem.stat(descriptor))
      if (Option.isSome(output) && isSameRegularFile(output.value, log.value))
        return true
    }
    return false
  })

const retireOversizedGatewayLog = (logPath: string, threshold: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const info = yield* fileSystem.stat(logPath)
    if (Number(info.size) <= threshold) return false
    yield* fileSystem.copyFile(logPath, `${logPath}.1`)
    yield* fileSystem.truncate(logPath)
    return true
  })

const capWrittenGatewayLog = (logPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const threshold = yield* Ref.make(GATEWAY_LOG_BYTE_CAP)
    const capOnce = Ref.get(threshold).pipe(
      Effect.flatMap((limit) => retireOversizedGatewayLog(logPath, limit)),
      Effect.flatMap((retired) =>
        retired ? Ref.set(threshold, GATEWAY_LOG_BYTE_CAP) : Effect.void,
      ),
      Effect.catch((reason) =>
        fileSystem.stat(logPath).pipe(
          Effect.map((info) => Number(info.size)),
          Effect.orElseSucceed(() => 0),
          Effect.flatMap((size) =>
            Ref.set(threshold, size + GATEWAY_LOG_BYTE_CAP),
          ),
          Effect.andThen(
            Effect.logWarning(
              `The Gateway log could not be capped; the next try is when it has grown by another ${GATEWAY_LOG_CAP_MEGABYTES} MB.`,
              { logPath, reason },
            ),
          ),
        ),
      ),
    )
    yield* capOnce
    yield* fileSystem.watch(logPath).pipe(Stream.runForEachArray(() => capOnce))
    yield* Effect.logWarning(
      "The Gateway log is no longer capped: the watch on its file ended.",
      { logPath },
    )
  }).pipe(
    Effect.catch((reason) =>
      Effect.logWarning(
        "The Gateway log is no longer capped: its file could not be watched.",
        { logPath, reason },
      ),
    ),
  )

export const capGatewayLog = (logPath: string) =>
  Effect.gen(function* () {
    if (!(yield* gatewayOutputIsWrittenTo(logPath))) return
    yield* capWrittenGatewayLog(logPath)
  })
