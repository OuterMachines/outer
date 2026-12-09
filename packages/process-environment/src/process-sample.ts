import { Data, Duration, Effect, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import {
  descendantsOf,
  readProcessTableOffThread,
} from "#process-environment/process-tree"

export type ProcessResourceSample = {
  readonly processId: number | null
  readonly processTitle: string
  readonly rssBytes: number
  readonly cpuTimeMs: number
  readonly eventLoopDelayMs: number | null
  readonly processCount: number | null
  readonly openFileCount: number | null
}

const DARWIN_PROC_PIDLISTFDS = 1
const DARWIN_PROC_PIDTASKINFO = 4
const DARWIN_TASK_INFO_BYTES = 96
const DARWIN_TASK_RESIDENT_OFFSET = 8
const DARWIN_TASK_USER_TIME_OFFSET = 16
const DARWIN_TASK_SYSTEM_TIME_OFFSET = 24
const DARWIN_FD_INFO_BYTES = 8
const DARWIN_FD_INFO_FIRST_CAPACITY = 1024
const LINUX_CLOCK_TICKS_PER_SECOND = 100
const LINUX_PAGE_BYTES = 4096
const PROCESS_TABLE_REUSE = Duration.seconds(1)
const PROCESS_TABLE_READ_BOUND = Duration.seconds(30)

export class ProcessSampleFailed extends Data.TaggedError(
  "ProcessSampleFailed",
)<{
  readonly processId: number
  readonly message: string
  readonly cause?: unknown
}> {}

type ProcessUsage = {
  readonly rssBytes: number
  readonly cpuTimeMs: number
  readonly openFileCount: number
}

type UsageReader = (
  processId: number,
) => Effect.Effect<ProcessUsage, ProcessSampleFailed>

const darwinUsageReader = Effect.gen(function* () {
  const { dlopen, FFIType, ptr } = yield* Effect.tryPromise(
    () => import("bun:ffi"),
  )
  const library = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pidinfo: {
      args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    mach_timebase_info: {
      args: [FFIType.ptr],
      returns: FFIType.i32,
    },
  })
  const timebase = new Uint32Array(2)
  if (library.symbols.mach_timebase_info(ptr(timebase)) !== 0)
    return yield* Effect.fail(new Error("mach_timebase_info failed."))
  const nanosecondsPerTick = (timebase[0] ?? 1) / (timebase[1] ?? 1)
  const taskInfo = new Uint8Array(DARWIN_TASK_INFO_BYTES)
  const taskView = new DataView(taskInfo.buffer)
  let fdInfo = new Uint8Array(
    DARWIN_FD_INFO_FIRST_CAPACITY * DARWIN_FD_INFO_BYTES,
  )
  const openFiles = (processId: number) => {
    for (;;) {
      const written = library.symbols.proc_pidinfo(
        processId,
        DARWIN_PROC_PIDLISTFDS,
        0n,
        ptr(fdInfo),
        fdInfo.byteLength,
      )
      if (written <= 0) return null
      if (written < fdInfo.byteLength)
        return Math.floor(written / DARWIN_FD_INFO_BYTES)
      fdInfo = new Uint8Array(fdInfo.byteLength * 2)
    }
  }
  const read: UsageReader = (processId) =>
    Effect.suspend(() => {
      const written = library.symbols.proc_pidinfo(
        processId,
        DARWIN_PROC_PIDTASKINFO,
        0n,
        ptr(taskInfo),
        taskInfo.byteLength,
      )
      const files = openFiles(processId)
      if (written !== DARWIN_TASK_INFO_BYTES || files === null)
        return Effect.fail(
          new ProcessSampleFailed({
            processId,
            message: `Process ${processId} could not be sampled; it has ended.`,
          }),
        )
      const ticks =
        taskView.getBigUint64(DARWIN_TASK_USER_TIME_OFFSET, true) +
        taskView.getBigUint64(DARWIN_TASK_SYSTEM_TIME_OFFSET, true)
      return Effect.succeed({
        rssBytes: Number(
          taskView.getBigUint64(DARWIN_TASK_RESIDENT_OFFSET, true),
        ),
        cpuTimeMs: Math.round((Number(ticks) * nanosecondsPerTick) / 1e6),
        openFileCount: files,
      })
    })
  return read
})

const linuxUsageReader = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const read: UsageReader = (processId) =>
    Effect.gen(function* () {
      const stat = yield* fileSystem.readFileString(`/proc/${processId}/stat`)
      const fields = stat
        .slice(stat.lastIndexOf(")") + 2)
        .trim()
        .split(/\s+/u)
      const userTicks = Number(fields[11])
      const systemTicks = Number(fields[12])
      const residentPages = Number(fields[21])
      if (
        !Number.isFinite(userTicks) ||
        !Number.isFinite(systemTicks) ||
        !Number.isFinite(residentPages)
      )
        return yield* Effect.fail(new Error("Malformed process stat."))
      const descriptors = yield* fileSystem.readDirectory(
        `/proc/${processId}/fd`,
      )
      return {
        rssBytes: residentPages * LINUX_PAGE_BYTES,
        cpuTimeMs: Math.round(
          ((userTicks + systemTicks) * 1000) / LINUX_CLOCK_TICKS_PER_SECOND,
        ),
        openFileCount: descriptors.length,
      }
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProcessSampleFailed({
            processId,
            message: `Process ${processId} could not be sampled; it has ended.`,
            cause,
          }),
      ),
    )
  return read
}).pipe(Effect.provide(BunFileSystem.layer))

const usageReader = Effect.runSync(
  Effect.cached(
    Effect.suspend(() =>
      process.platform === "darwin"
        ? darwinUsageReader
        : process.platform === "linux"
          ? linuxUsageReader
          : Effect.fail(
              new Error(
                `Process sampling is not available on ${process.platform}.`,
              ),
            ),
    ),
  ),
)

const processRows = Effect.runSync(
  Effect.cachedWithTTL(
    readProcessTableOffThread.pipe(
      Effect.timeoutOption(PROCESS_TABLE_READ_BOUND),
      Effect.map((read) => Option.getOrUndefined(read) ?? null),
    ),
    PROCESS_TABLE_REUSE,
  ),
)

export function sampleProcessResources(input: {
  readonly processId: number
  readonly processTitle: string
}): Effect.Effect<ProcessResourceSample, ProcessSampleFailed> {
  return Effect.gen(function* () {
    const read = yield* usageReader
    const usage = yield* read(input.processId)
    const rows = yield* processRows
    return {
      processId: input.processId,
      processTitle: input.processTitle,
      rssBytes: usage.rssBytes,
      cpuTimeMs: usage.cpuTimeMs,
      eventLoopDelayMs: null,
      processCount:
        rows === null ? null : 1 + descendantsOf(rows, input.processId).length,
      openFileCount: usage.openFileCount,
    }
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof ProcessSampleFailed
        ? Effect.fail(cause)
        : Effect.fail(
            new ProcessSampleFailed({
              processId: input.processId,
              message: `Process ${input.processId} could not be sampled.`,
              cause,
            }),
          ),
    ),
  )
}
