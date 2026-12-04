import { BunFileSystem } from "@effect/platform-bun"
import { placeError } from "#services/place/service"
import {
  descendantsOf,
  openProcessTable,
} from "@outer/process-environment/process-tree"
import { Effect, FileSystem, Schema } from "effect"

const DARWIN_SYSTEM_LIBRARY = "/usr/lib/libSystem.B.dylib"
const PROC_PIDTBSDINFO = 3
const PROC_PIDTASKINFO = 4
const PROC_TASKINFO_BYTES = 96
const PROC_TASKINFO_RESIDENT = 8
const PROC_BSDINFO_BYTES = 136
const PROC_BSDINFO_STATUS = 4
const PROC_BSDINFO_PROCESS = 12
const PROC_BSDINFO_PARENT = 16
const PROC_BSDINFO_START_SECONDS = 120
const PROC_BSDINFO_START_MICROSECONDS = 128
const DARWIN_ZOMBIE_STATUS = 5
const HOST_VM_INFO64 = 4
const HOST_VM_INFO64_COUNT = 38
const VM_FREE_PAGES = 0
const VM_INACTIVE_PAGES = 2
const VM_PURGEABLE_PAGES = 22
const SANDBOX_FILTER_NONE = 0
const SANDBOX_CHECK_NO_REPORT = 0x40000000
const PROC_PIDPATHINFO_MAXSIZE = 4096
const CTL_KERN = 1
const KERN_PROCARGS2 = 49
const PROCARGS_BYTES = 262_144
const LINUX_C_LIBRARY = "libc.so.6"
const LANDLOCK_CREATE_RULESET = 444n
const LANDLOCK_CREATE_RULESET_VERSION = 1

type DarwinProcessRecord =
  | {
      readonly kind: "incomplete"
      readonly written: number
      readonly errno: number
    }
  | {
      readonly kind: "read"
      readonly processId: number
      readonly zombie: boolean
      readonly parentProcessId: number
      readonly startSeconds: bigint
      readonly startMicroseconds: bigint
    }

type DarwinSandboxLook = {
  readonly executablePath: string | null
  readonly sandboxed: boolean
  readonly allowedOperations: ReadonlyArray<string>
  readonly parentProcessId: number | null
}

export type LocalProcessLaunch = {
  readonly parentProcessId: number
  readonly commandLine: string
}

export type LocalProcessCommandLook =
  | { readonly kind: "gone" }
  | { readonly kind: "unreadable"; readonly reason: string }
  | {
      readonly kind: "observed"
      readonly executable: string
      readonly words: ReadonlyArray<string>
    }

export type LocalProcessLaunchLook =
  | { readonly kind: "gone" }
  | { readonly kind: "unreadable"; readonly reason: string }
  | { readonly kind: "observed"; readonly launch: LocalProcessLaunch }

async function loadDarwinKernel() {
  const { dlopen, FFIType, ptr, read } = await import("bun:ffi")
  const { symbols } = dlopen(DARWIN_SYSTEM_LIBRARY, {
    proc_pidinfo: {
      args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    mach_host_self: { args: [], returns: FFIType.u32 },
    host_statistics64: {
      args: [FFIType.u32, FFIType.i32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    host_page_size: {
      args: [FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    __error: { args: [], returns: FFIType.ptr },
    sandbox_check: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    proc_pidpath: {
      args: [FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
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
    getsid: { args: [FFIType.i32], returns: FFIType.i32 },
  })
  const lastErrno = () => {
    const location = symbols.__error()
    return location === null ? 0 : read.i32(location, 0)
  }
  const host = symbols.mach_host_self()
  const denies = (processId: number, operation: string) =>
    symbols.sandbox_check(
      processId,
      new TextEncoder().encode(`${operation}\0`),
      SANDBOX_FILTER_NONE | SANDBOX_CHECK_NO_REPORT,
    ) === 1
  const kernel = {
    session: (processId: number) => {
      const session = symbols.getsid(processId)
      return session < 0 ? null : session
    },
    record: (processId: number): DarwinProcessRecord => {
      const record = new Uint8Array(PROC_BSDINFO_BYTES)
      const written = symbols.proc_pidinfo(
        processId,
        PROC_PIDTBSDINFO,
        0n,
        ptr(record),
        record.byteLength,
      )
      if (written !== record.byteLength)
        return { kind: "incomplete", written, errno: lastErrno() }
      const view = new DataView(record.buffer)
      return {
        kind: "read",
        processId: view.getUint32(PROC_BSDINFO_PROCESS, true),
        zombie:
          view.getUint32(PROC_BSDINFO_STATUS, true) === DARWIN_ZOMBIE_STATUS,
        parentProcessId: view.getUint32(PROC_BSDINFO_PARENT, true),
        startSeconds: view.getBigUint64(PROC_BSDINFO_START_SECONDS, true),
        startMicroseconds: view.getBigUint64(
          PROC_BSDINFO_START_MICROSECONDS,
          true,
        ),
      }
    },
    sandbox: (
      processId: number,
      operations: ReadonlyArray<string>,
    ): DarwinSandboxLook => {
      const path = new Uint8Array(PROC_PIDPATHINFO_MAXSIZE)
      const written = symbols.proc_pidpath(
        processId,
        ptr(path),
        path.byteLength,
      )
      const sandboxed =
        symbols.sandbox_check(processId, null, SANDBOX_FILTER_NONE) === 1
      const allowedOperations = operations.filter(
        (operation) => !denies(processId, operation),
      )
      const after = kernel.record(processId)
      return {
        executablePath:
          written > 0
            ? new TextDecoder().decode(path.subarray(0, written))
            : null,
        sandboxed,
        allowedOperations,
        parentProcessId:
          after.kind === "read" && after.processId === processId
            ? after.parentProcessId
            : null,
      }
    },
    executable: (processId: number) => {
      const path = new Uint8Array(PROC_PIDPATHINFO_MAXSIZE)
      const written = symbols.proc_pidpath(
        processId,
        ptr(path),
        path.byteLength,
      )
      return written > 0
        ? new TextDecoder().decode(path.subarray(0, written))
        : null
    },
    words: (processId: number) => {
      const name = new Int32Array([CTL_KERN, KERN_PROCARGS2, processId])
      const buffer = new Uint8Array(PROCARGS_BYTES)
      const size = new BigUint64Array([BigInt(PROCARGS_BYTES)])
      if (symbols.sysctl(ptr(name), 3, ptr(buffer), ptr(size), null, 0n) !== 0)
        return null
      const bytes = buffer.subarray(0, Number(size[0] ?? 0n))
      if (bytes.length < 4) return null
      const count = new DataView(bytes.buffer).getInt32(0, true)
      const decoder = new TextDecoder()
      let index = bytes.indexOf(0, 4)
      if (index < 0) return null
      while (index < bytes.length && bytes[index] === 0) index += 1
      const words: Array<string> = []
      while (words.length < count && index < bytes.length) {
        const end = bytes.indexOf(0, index)
        const stop = end < 0 ? bytes.length : end
        words.push(decoder.decode(bytes.subarray(index, stop)))
        index = stop + 1
      }
      return words.length === count ? words : null
    },
    residentBytes: (processId: number) => {
      const info = new Uint8Array(PROC_TASKINFO_BYTES)
      const written = symbols.proc_pidinfo(
        processId,
        PROC_PIDTASKINFO,
        0n,
        ptr(info),
        info.byteLength,
      )
      if (written !== info.byteLength) return null
      const resident = new DataView(info.buffer).getBigUint64(
        PROC_TASKINFO_RESIDENT,
        true,
      )
      return Number(resident)
    },
    availableMemoryBytes: () => {
      const statistics = new Uint32Array(HOST_VM_INFO64_COUNT)
      const count = new Uint32Array([HOST_VM_INFO64_COUNT])
      const pageSize = new BigUint64Array(1)
      if (
        symbols.host_statistics64(
          host,
          HOST_VM_INFO64,
          ptr(statistics),
          ptr(count),
        ) !== 0 ||
        symbols.host_page_size(host, ptr(pageSize)) !== 0
      )
        return null
      const pages =
        (statistics[VM_FREE_PAGES] ?? 0) +
        (statistics[VM_INACTIVE_PAGES] ?? 0) +
        (statistics[VM_PURGEABLE_PAGES] ?? 0)
      const available = pages * Number(pageSize[0])
      return Number.isSafeInteger(available) ? available : null
    },
  }
  return kernel
}

type DarwinKernel = Awaited<ReturnType<typeof loadDarwinKernel>>

let loadingDarwinKernel: Promise<DarwinKernel> | undefined

const kernelFailure = (cause: unknown) =>
  placeError({
    code: "validation_failed",
    message: "The kernel's process table could not be read.",
    cause,
  })

export const darwinKernel = Effect.tryPromise({
  try: () => {
    loadingDarwinKernel ??= loadDarwinKernel().catch((cause: unknown) => {
      loadingDarwinKernel = undefined
      throw cause
    })
    return loadingDarwinKernel
  },
  catch: kernelFailure,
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
    catch: kernelFailure,
  })

const gone: LocalProcessLaunchLook = { kind: "gone" }

const unreadableUnlessGone = (processId: number, reason: string) =>
  processExists(processId).pipe(
    Effect.map(
      (exists): LocalProcessLaunchLook =>
        exists ? { kind: "unreadable", reason } : gone,
    ),
  )

type ProcFileRead =
  | { readonly kind: "read"; readonly text: string }
  | { readonly kind: "gone" }
  | { readonly kind: "unreadable"; readonly reason: string }

const observeLinuxLaunch = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const read = (file: string) =>
      fs.readFileString(`/proc/${processId}/${file}`).pipe(
        Effect.map((text): ProcFileRead => ({ kind: "read", text })),
        Effect.catch((cause) =>
          Effect.succeed<ProcFileRead>(
            cause.reason._tag === "NotFound"
              ? { kind: "gone" }
              : {
                  kind: "unreadable",
                  reason: `/proc/${processId}/${file} could not be read: ${cause.message}`,
                },
          ),
        ),
      )
    const stat = yield* read("stat")
    if (stat.kind === "gone") return gone
    if (stat.kind === "unreadable")
      return yield* unreadableUnlessGone(processId, stat.reason)
    const close = stat.text.lastIndexOf(")")
    const fields = stat.text
      .slice(close + 2)
      .trim()
      .split(/\s+/u)
    const parentProcessId = Number(fields[1])
    if (
      close < 0 ||
      !stat.text.startsWith(`${processId} (`) ||
      !Number.isSafeInteger(parentProcessId)
    )
      return yield* Effect.fail(kernelFailure("Malformed process stat"))
    if (fields[0] === "Z" || fields[0] === "X") return gone
    const commandLine = yield* read("cmdline")
    if (commandLine.kind === "gone") return gone
    if (commandLine.kind === "unreadable")
      return yield* unreadableUnlessGone(processId, commandLine.reason)
    const words = commandLine.text.split("\0")
    if (words.at(-1) === "") words.pop()
    if (words.length === 0)
      return yield* unreadableUnlessGone(
        processId,
        `/proc/${processId}/cmdline is empty`,
      )
    const look: LocalProcessLaunchLook = {
      kind: "observed",
      launch: { parentProcessId, commandLine: words.join(" ").trim() },
    }
    return look
  }).pipe(Effect.provide(BunFileSystem.layer))

export const observeLinuxProcessLaunch = (processId: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.fail(kernelFailure("Unsafe process identifier"))
    if (process.platform === "linux") return observeLinuxLaunch(processId)
    return Effect.fail(kernelFailure("Unsupported process table backend"))
  })

const goneCommand: LocalProcessCommandLook = { kind: "gone" }

const unreadableCommandUnlessGone = (processId: number, reason: string) =>
  processExists(processId).pipe(
    Effect.map(
      (exists): LocalProcessCommandLook =>
        exists ? { kind: "unreadable", reason } : goneCommand,
    ),
  )

const observeDarwinCommand = (processId: number) =>
  Effect.gen(function* () {
    const kernel = yield* darwinKernel
    const executable = kernel.executable(processId)
    const words = kernel.words(processId)
    if (executable === null || words === null)
      return yield* unreadableCommandUnlessGone(
        processId,
        `process ${String(processId)}'s program could not be read`,
      )
    const look: LocalProcessCommandLook = {
      kind: "observed",
      executable,
      words,
    }
    return look
  })

const observeLinuxCommand = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const link = yield* fs.readLink(`/proc/${processId}/exe`).pipe(
      Effect.map((target): string | null | undefined => target),
      Effect.catch((cause) =>
        Effect.succeed(
          cause._tag === "PlatformError" &&
            cause.reason._tag === "PermissionDenied"
            ? null
            : undefined,
        ),
      ),
    )
    const commandLine = yield* fs
      .readFileString(`/proc/${processId}/cmdline`)
      .pipe(Effect.option)
    const words =
      commandLine._tag === "None" ? [] : commandLine.value.split("\0")
    if (words.at(-1) === "") words.pop()
    const executable = link === null ? words[0] : link
    if (executable === undefined || commandLine._tag === "None")
      return yield* unreadableCommandUnlessGone(
        processId,
        `/proc/${processId} could not be read`,
      )
    const look: LocalProcessCommandLook = {
      kind: "observed",
      executable,
      words,
    }
    return look
  }).pipe(Effect.provide(BunFileSystem.layer))

const LINUX_RESIDENT_LINE = /^VmRSS:\s+(\d+)\s+kB$/mu

const observeLinuxResident = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const status = yield* fs
      .readFileString(`/proc/${String(processId)}/status`)
      .pipe(Effect.orElseSucceed(() => ""))
    const kibibytes = LINUX_RESIDENT_LINE.exec(status)?.[1]
    return kibibytes === undefined ? null : Number(kibibytes) * 1024
  }).pipe(Effect.provide(BunFileSystem.layer))

const observeLocalProcessResident = (processId: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.fail(kernelFailure("Unsafe process identifier"))
    if (process.platform === "darwin")
      return Effect.map(darwinKernel, (kernel) =>
        kernel.residentBytes(processId),
      )
    if (process.platform === "linux") return observeLinuxResident(processId)
    return Effect.fail(kernelFailure("Unsupported process table backend"))
  })

export const observeLocalProcessTreesResident = (
  roots: ReadonlyArray<number>,
): Effect.Effect<number | null, Effect.Error<typeof openProcessTable>> =>
  Effect.gen(function* () {
    const rows = yield* Effect.acquireUseRelease(
      openProcessTable,
      (table) => Effect.sync(() => table.read() ?? []),
      (table) => table.close,
    )
    const running = new Set(rows.map((row) => row.pid))
    const found = new Set<number>()
    for (const root of roots)
      if (root > 1 && running.has(root)) {
        found.add(root)
        for (const row of descendantsOf(rows, root)) found.add(row.pid)
      }
    if (found.size === 0) return null
    let resident = 0
    for (const processId of found)
      resident +=
        (yield* observeLocalProcessResident(processId).pipe(
          Effect.orElseSucceed(() => null),
        )) ?? 0
    return resident
  })

export const observeLocalProcessCommand = (processId: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.fail(kernelFailure("Unsafe process identifier"))
    if (process.platform === "darwin") return observeDarwinCommand(processId)
    if (process.platform === "linux") return observeLinuxCommand(processId)
    return Effect.fail(kernelFailure("Unsupported process table backend"))
  })

export const observeDarwinSandbox = (
  processId: number,
  operations: ReadonlyArray<string>,
) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(processId) || processId <= 1)
      return Effect.fail(kernelFailure("Unsafe process identifier"))
    if (process.platform !== "darwin")
      return Effect.fail(kernelFailure("Unsupported sandbox backend"))
    return darwinKernel.pipe(
      Effect.map((kernel) => kernel.sandbox(processId, operations)),
    )
  })

export const observeHostAvailableMemoryBytes = Effect.suspend(() =>
  process.platform === "darwin"
    ? darwinKernel.pipe(
        Effect.map((kernel) => kernel.availableMemoryBytes()),
        Effect.orElseSucceed(() => null),
      )
    : Effect.succeed(null),
)

export const linuxLandlockAbi = Effect.tryPromise({
  try: async () => {
    const { dlopen, FFIType } = await import("bun:ffi")
    const library = dlopen(LINUX_C_LIBRARY, {
      syscall: {
        args: [FFIType.i64, FFIType.ptr, FFIType.u64, FFIType.u32],
        returns: FFIType.i64,
      },
    })
    try {
      return Number(
        library.symbols.syscall(
          LANDLOCK_CREATE_RULESET,
          null,
          0n,
          LANDLOCK_CREATE_RULESET_VERSION,
        ),
      )
    } finally {
      library.close()
    }
  },
  catch: kernelFailure,
}).pipe(
  Effect.map((version) => Math.max(version, 0)),
  Effect.orElseSucceed(() => 0),
)
