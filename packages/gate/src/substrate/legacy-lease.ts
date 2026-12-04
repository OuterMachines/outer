import { Data, Effect, Option, Predicate, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"

const LEGACY_ROOT_FILES = [
  "substrate.lease",
  "substrate.lease.heartbeat",
  "substrate.relocation",
] as const

const LegacyLeaseRecord = Schema.Struct({
  holderPid: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  holderProcess: Schema.optional(
    Schema.Struct({ bootId: Schema.String, startTime: Schema.String }),
  ),
  released: Schema.Boolean,
})
type LegacyLeaseRecord = Schema.Schema.Type<typeof LegacyLeaseRecord>

const decodeLegacyLease = Schema.decodeUnknownOption(
  Schema.fromJsonString(LegacyLeaseRecord),
)

export type LegacyLeaseHolder = { readonly pid: number }

class LegacyProcessUnreadable extends Data.TaggedError(
  "LegacyProcessUnreadable",
)<{ readonly message: string }> {}

const unreadable = (message: string) => () =>
  new LegacyProcessUnreadable({ message })

const LINUX_BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id"
const LINUX_STAT_START_TIME_INDEX = 19
const DARWIN_SYSTEM_LIBRARY = "/usr/lib/libSystem.B.dylib"
const DARWIN_BOOT_SESSION_NAME = "kern.bootsessionuuid"
const DARWIN_BOOT_SESSION_BYTES = 64
const DARWIN_PROCESS_NAME = [1, 14, 1] as const
const DARWIN_KINFO_PROC_BYTES = 648
const DARWIN_START_SECONDS_OFFSET = 0
const DARWIN_START_MICROSECONDS_OFFSET = 8
const DARWIN_PROCESS_STATE_OFFSET = 36
const DARWIN_PROCESS_ID_OFFSET = 40
const DARWIN_ZOMBIE_STATE = 5

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Predicate.isObject(error) && error.code === "EPERM"
  }
}

const darwinSystem = Effect.tryPromise({
  try: () => import("bun:ffi"),
  catch: unreadable("Unable to load the foreign function interface."),
}).pipe(
  Effect.flatMap(({ dlopen, FFIType, ptr }) =>
    Effect.try({
      try: () => ({
        ptr,
        library: dlopen(DARWIN_SYSTEM_LIBRARY, {
          sysctl: {
            args: [
              FFIType.ptr,
              FFIType.u32,
              FFIType.ptr,
              FFIType.ptr,
              FFIType.ptr,
              FFIType.u64,
            ],
            returns: FFIType.i32,
          },
          sysctlbyname: {
            args: [
              FFIType.ptr,
              FFIType.ptr,
              FFIType.ptr,
              FFIType.ptr,
              FFIType.u64,
            ],
            returns: FFIType.i32,
          },
        }),
      }),
      catch: unreadable("Unable to open the system library."),
    }),
  ),
)

const withDarwinSystem = <A>(
  use: (
    system: Effect.Success<typeof darwinSystem>,
  ) => Effect.Effect<A, LegacyProcessUnreadable>,
) =>
  Effect.acquireUseRelease(darwinSystem, use, (system) =>
    Effect.sync(() => system.library.close()),
  )

const darwinBootId = withDarwinSystem(({ library, ptr }) => {
  const name = new TextEncoder().encode(`${DARWIN_BOOT_SESSION_NAME}\0`)
  const value = new Uint8Array(DARWIN_BOOT_SESSION_BYTES)
  const length = new BigUint64Array([BigInt(value.byteLength)])
  const status = library.symbols.sysctlbyname(
    ptr(name),
    ptr(value),
    ptr(length),
    null,
    0,
  )
  const bootId = new TextDecoder()
    .decode(value.subarray(0, Number(length[0])))
    .replace(/\0+$/u, "")
  return status === 0 && bootId !== ""
    ? Effect.succeed(bootId)
    : Effect.fail(unreadable("Unable to read this boot's session id.")())
})

const darwinStartTime = (pid: number) =>
  withDarwinSystem(({ library, ptr }) => {
    const name = Int32Array.from([...DARWIN_PROCESS_NAME, pid])
    const record = new Uint8Array(DARWIN_KINFO_PROC_BYTES)
    const length = new BigUint64Array([BigInt(record.byteLength)])
    const status = library.symbols.sysctl(
      ptr(name),
      name.length,
      ptr(record),
      ptr(length),
      null,
      0,
    )
    const view = new DataView(record.buffer)
    if (status === 0 && length[0] === 0n) return Effect.succeed(undefined)
    if (
      status !== 0 ||
      length[0] !== BigInt(DARWIN_KINFO_PROC_BYTES) ||
      view.getInt32(DARWIN_PROCESS_ID_OFFSET, true) !== pid
    )
      return Effect.fail(
        unreadable("Unable to read the process's start time.")(),
      )
    if (record[DARWIN_PROCESS_STATE_OFFSET] === DARWIN_ZOMBIE_STATE)
      return Effect.succeed(undefined)
    const seconds = view.getBigInt64(DARWIN_START_SECONDS_OFFSET, true)
    const microseconds = view.getInt32(DARWIN_START_MICROSECONDS_OFFSET, true)
    return Effect.succeed(`${seconds}.${String(microseconds).padStart(6, "0")}`)
  })

const linuxBootId = (fileSystem: EffectFileSystem) =>
  fileSystem.readFileString(LINUX_BOOT_ID_PATH).pipe(
    Effect.map((text) => text.trim()),
    Effect.mapError(unreadable("Unable to read this boot's id.")),
  )

const linuxStartTime = (fileSystem: EffectFileSystem, pid: number) =>
  Effect.gen(function* () {
    const stat = yield* fileSystem
      .readFileString(`/proc/${pid}/stat`)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(undefined)
            : Effect.fail(
                unreadable("Unable to read the process's start time.")(),
              ),
        ),
      )
    if (stat === undefined) return undefined
    const close = stat.lastIndexOf(")")
    const fields = stat
      .slice(close + 2)
      .trim()
      .split(/\s+/u)
    const startTime = fields[LINUX_STAT_START_TIME_INDEX]
    if (close < 0 || startTime === undefined)
      return yield* Effect.fail(
        unreadable("The process's stat record is malformed.")(),
      )
    return fields[0] === "Z" || fields[0] === "X" ? undefined : startTime
  })

function readBootId(fileSystem: EffectFileSystem) {
  if (process.platform === "linux") return linuxBootId(fileSystem)
  if (process.platform === "darwin") return darwinBootId
  return Effect.fail(unreadable("This platform has no boot id reader.")())
}

function readProcessStartTime(fileSystem: EffectFileSystem, pid: number) {
  if (process.platform === "linux") return linuxStartTime(fileSystem, pid)
  if (process.platform === "darwin") return darwinStartTime(pid)
  return Effect.fail(unreadable("This platform has no start time reader.")())
}

function holderAlive(
  fileSystem: EffectFileSystem,
  record: LegacyLeaseRecord,
): Effect.Effect<boolean> {
  const byPidAlone = Effect.sync(() => pidAlive(record.holderPid))
  const recorded = record.holderProcess
  if (recorded === undefined) return byPidAlone
  return Effect.gen(function* () {
    if ((yield* readBootId(fileSystem)) !== recorded.bootId) return false
    return (
      (yield* readProcessStartTime(fileSystem, record.holderPid)) ===
      recorded.startTime
    )
  }).pipe(Effect.catch(() => byPidAlone))
}

export function liveLegacyLeaseHolder(options: {
  readonly substrateRoot: string
}): Effect.Effect<
  LegacyLeaseHolder | undefined,
  never,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const text = yield* fileSystem
      .readFileString(path.join(options.substrateRoot, LEGACY_ROOT_FILES[0]))
      .pipe(Effect.option)
    const record = Option.flatMap(text, decodeLegacyLease)
    if (Option.isNone(record) || record.value.released) return undefined
    if (record.value.holderPid === process.pid) return undefined
    return (yield* holderAlive(fileSystem, record.value))
      ? { pid: record.value.holderPid }
      : undefined
  })
}

export function removeLegacyLeaseFiles(options: {
  readonly substrateRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* Effect.forEach(
      LEGACY_ROOT_FILES,
      (name) =>
        fileSystem.remove(path.join(options.substrateRoot, name), {
          force: true,
        }),
      { discard: true },
    )
  })
}
