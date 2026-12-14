import { createHash, randomFillSync } from "node:crypto"
import { readFileSync } from "node:fs"
import {
  constants as zlibConstants,
  gunzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from "node:zlib"
import { Schema } from "effect"
import { buildStaticPrelude, disableDynamicCode } from "#cryo/bootstrap"
import type { CryoJsonObject } from "#cryo/json"
import {
  CRYO_WASM_FILE,
  LEGACY_WASM_FILE,
  LEGACY_WASM_SHA256,
} from "#cryo/wasm-file"
import wasmManifest from "#cryo-wasm-manifest" with { type: "json" }
import {
  CryoModuleIdentitySchema,
  type CryoModulePlan,
  type CryoModuleIdentity,
  validateModulePlan,
} from "#cryo/module-plan"

export const CRYO_MAGIC = new Uint8Array([
  0x43, 0x52, 0x59, 0x4f, 0x31, 0x00, 0x00, 0x00,
]) // "CRYO1\0\0\0"
export const WASM_PAGE_BYTES = 65536
export const MIN_MEMORY_PAGES = 10
export const DEFAULT_MAX_MEMORY_BYTES = 32 * 1024 * 1024
export const DEFAULT_MAX_STACK_BYTES = 384 * 1024

export const CRYO_STATUS = {
  IDLE: 0,
  PENDING: 1,
  COMPLETED: 2,
  ERROR: 3,
} as const

export type CryoStatusCode = (typeof CRYO_STATUS)[keyof typeof CRYO_STATUS]

export interface PendingHostCall {
  readonly callId: number
  readonly tool: string
  readonly argsJson: string
}

export interface ConsoleEntry {
  readonly level: "log" | "info" | "warn" | "error" | "debug"
  readonly text: string
}

export interface SnapshotHeader {
  readonly version: 1
  readonly wasmSha256: string
  readonly memoryPages: number
  readonly maxMemoryBytes: number
  readonly maxStackBytes: number
  readonly allowEval: boolean
  readonly codec: "zstd" | "gzip" | "zstd-delta-v2"
  readonly memorySha256?: string
  readonly delta: boolean
  readonly baselineKind?: "prelude" | "raw"
  readonly rawMemoryBytes: number
  readonly pendingCalls: ReadonlyArray<PendingHostCall>
  readonly consoleEntries: ReadonlyArray<ConsoleEntry>
  readonly activeCpuMs: number
  readonly metadata?: CryoJsonObject
  readonly modules?: CryoModuleIdentity
}

interface CompressedPayload {
  readonly codec: "zstd" | "gzip"
  readonly data: Uint8Array
}

interface WasmUtf8Slice {
  readonly ptr: number
  readonly len: number
}

export interface RestoredWasmVm {
  readonly vm: CryoWasmVm
  readonly header: SnapshotHeader
}

export interface DecodedSnapshotEnvelope {
  readonly header: SnapshotHeader
  readonly payload: Uint8Array
}

const SnapshotHeaderSchema = Schema.Struct({
  version: Schema.Literal(1),
  wasmSha256: Schema.String,
  memoryPages: Schema.Number,
  maxMemoryBytes: Schema.Number,
  maxStackBytes: Schema.Number,
  allowEval: Schema.Boolean,
  codec: Schema.Literals(["zstd", "gzip", "zstd-delta-v2"]),
  memorySha256: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  ),
  delta: Schema.Boolean,
  baselineKind: Schema.optionalKey(Schema.Literals(["prelude", "raw"])),
  rawMemoryBytes: Schema.Number,
  pendingCalls: Schema.Array(
    Schema.Struct({
      callId: Schema.Number,
      tool: Schema.String,
      argsJson: Schema.String,
    }),
  ),
  consoleEntries: Schema.Array(
    Schema.Struct({
      level: Schema.Literals(["log", "info", "warn", "error", "debug"]),
      text: Schema.String,
    }),
  ),
  activeCpuMs: Schema.Number,
  metadata: Schema.optionalKey(Schema.JsonObject),
  modules: Schema.optionalKey(CryoModuleIdentitySchema),
})

const decodeSnapshotHeader = Schema.decodeUnknownSync(
  Schema.fromJsonString(SnapshotHeaderSchema),
)

function toStatusCode(code: number): CryoStatusCode {
  if (
    code === CRYO_STATUS.IDLE ||
    code === CRYO_STATUS.PENDING ||
    code === CRYO_STATUS.COMPLETED ||
    code === CRYO_STATUS.ERROR
  ) {
    return code
  }
  throw new Error(`Unexpected Cryo WASM status code: ${code}`)
}

function requireWasmExport(
  exports: WebAssembly.Exports,
  name: string,
): Function {
  const fn = exports[name]
  if (typeof fn !== "function") {
    throw new Error(`Missing Cryo WASM export function: ${name}`)
  }
  return fn
}

function bindWasmExports(raw: WebAssembly.Exports): CryoWasmExports {
  const _initialize = requireWasmExport(raw, "_initialize")
  const cryo_alloc = requireWasmExport(raw, "cryo_alloc")
  const cryo_free = requireWasmExport(raw, "cryo_free")
  const cryo_init = requireWasmExport(raw, "cryo_init")
  const cryo_drain_jobs = requireWasmExport(raw, "cryo_drain_jobs")
  const cryo_eval = requireWasmExport(raw, "cryo_eval")
  const cryo_module = raw.cryo_module
  const cryo_resolve_call = requireWasmExport(raw, "cryo_resolve_call")
  const cryo_reject_call = requireWasmExport(raw, "cryo_reject_call")
  const cryo_gc = requireWasmExport(raw, "cryo_gc")
  const cryo_status = requireWasmExport(raw, "cryo_status")
  const cryo_result_ptr = requireWasmExport(raw, "cryo_result_ptr")
  const cryo_result_len = requireWasmExport(raw, "cryo_result_len")
  const cryo_pending_count = requireWasmExport(raw, "cryo_pending_count")
  const cryo_memory_used = requireWasmExport(raw, "cryo_memory_used")

  return {
    _initialize: () => {
      _initialize()
    },
    cryo_alloc: (size) => Number(cryo_alloc(size)),
    cryo_free: (ptr) => {
      cryo_free(ptr)
    },
    cryo_init: (maxMemoryBytes, maxStackBytes) =>
      Number(cryo_init(maxMemoryBytes, maxStackBytes)),
    cryo_drain_jobs: () => Number(cryo_drain_jobs()),
    cryo_eval: (codePtr, codeLen, filenamePtr, filenameLen) =>
      Number(cryo_eval(codePtr, codeLen, filenamePtr, filenameLen)),
    cryo_module: (codePtr, codeLen, filenamePtr, filenameLen, start) => {
      if (typeof cryo_module !== "function")
        throw new Error("This Cryo engine cannot load modules")
      return Number(
        cryo_module(codePtr, codeLen, filenamePtr, filenameLen, start),
      )
    },
    cryo_resolve_call: (callId, hasValue, jsonPtr, jsonLen) =>
      Number(cryo_resolve_call(callId, hasValue, jsonPtr, jsonLen)),
    cryo_reject_call: (callId, msgPtr, msgLen) =>
      Number(cryo_reject_call(callId, msgPtr, msgLen)),
    cryo_gc: () => {
      cryo_gc()
    },
    cryo_status: () => Number(cryo_status()),
    cryo_result_ptr: () => Number(cryo_result_ptr()),
    cryo_result_len: () => Number(cryo_result_len()),
    cryo_pending_count: () => Number(cryo_pending_count()),
    cryo_memory_used: () => Number(cryo_memory_used()),
  }
}

interface CryoWasmExports {
  readonly _initialize: () => void
  readonly cryo_alloc: (size: number) => number
  readonly cryo_free: (ptr: number) => void
  readonly cryo_init: (maxMemoryBytes: number, maxStackBytes: number) => number
  readonly cryo_drain_jobs: () => number
  readonly cryo_eval: (
    codePtr: number,
    codeLen: number,
    filenamePtr: number,
    filenameLen: number,
  ) => number
  readonly cryo_module: (
    codePtr: number,
    codeLen: number,
    filenamePtr: number,
    filenameLen: number,
    start: number,
  ) => number
  readonly cryo_resolve_call: (
    callId: number,
    hasValue: number,
    jsonPtr: number,
    jsonLen: number,
  ) => number
  readonly cryo_reject_call: (
    callId: number,
    msgPtr: number,
    msgLen: number,
  ) => number
  readonly cryo_gc: () => void
  readonly cryo_status: () => number
  readonly cryo_result_ptr: () => number
  readonly cryo_result_len: () => number
  readonly cryo_pending_count: () => number
  readonly cryo_memory_used: () => number
}

const CONSOLE_LEVELS: ReadonlyArray<ConsoleEntry["level"]> = [
  "log",
  "info",
  "warn",
  "error",
  "debug",
]

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

let cachedWasm: {
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly module: WebAssembly.Module
} | null = null

export function supportsCryoSnapshot(wasmSha256: string): boolean {
  return (
    wasmSha256 === wasmManifest.wasmSha256 || wasmSha256 === LEGACY_WASM_SHA256
  )
}

function snapshotEngine(digest: string, explicit?: string) {
  return (
    explicit ?? (digest === LEGACY_WASM_SHA256 ? LEGACY_WASM_FILE : undefined)
  )
}

export function loadCryoWasm(wasmPath?: string) {
  if (!wasmPath && cachedWasm) return cachedWasm
  const resolved = wasmPath ?? CRYO_WASM_FILE
  const bytes = new Uint8Array(readFileSync(resolved))
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  if (
    (resolved === CRYO_WASM_FILE && sha256 !== wasmManifest.wasmSha256) ||
    (resolved === LEGACY_WASM_FILE && sha256 !== LEGACY_WASM_SHA256)
  )
    throw new Error("Cryo engine does not match its bundled digest")
  const module = new WebAssembly.Module(bytes)
  const loaded = { bytes, sha256, module }
  if (!wasmPath) cachedWasm = loaded
  return loaded
}

function compressBytes(raw: Uint8Array): CompressedPayload {
  return {
    codec: "zstd",
    data: new Uint8Array(
      zstdCompressSync(raw, {
        params: {
          [zlibConstants.ZSTD_c_compressionLevel]: 6,
        },
      }),
    ),
  }
}

function decompressBytes(data: Uint8Array, codec: "zstd" | "gzip"): Uint8Array {
  if (codec === "zstd") {
    return new Uint8Array(zstdDecompressSync(data))
  }
  return new Uint8Array(gunzipSync(data))
}

function xorDelta(current: Uint8Array, baseline: Uint8Array): Uint8Array {
  const out = new Uint8Array(current.length)
  const overlap = Math.min(current.length, baseline.length)
  for (let i = 0; i < overlap; i++) {
    out[i] = current[i]! ^ baseline[i]!
  }
  if (current.length > overlap) {
    out.set(current.subarray(overlap), overlap)
  }
  return out
}

const baselineCache = new Map<string, Uint8Array>()

function baselineImage(
  kind: "raw" | "prelude",
  maxMemoryBytes: number,
  maxStackBytes: number,
  allowEval: boolean,
  wasmPath: string | undefined,
  purpose: "boot" | "delta-v2",
): Uint8Array {
  const loaded = loadCryoWasm(wasmPath)
  const key = [
    purpose,
    kind,
    loaded.sha256,
    maxMemoryBytes,
    maxStackBytes,
    allowEval,
  ].join(":")
  const existing = baselineCache.get(key)
  if (existing) return existing

  const options = { maxMemoryBytes, maxStackBytes, allowEval, wasmPath }
  const vm = CryoWasmVm.createColdUnprimed(
    purpose === "boot"
      ? options
      : {
          ...options,
          clockMs: () => 0,
          randomFill: (buf) => {
            buf.fill(0)
          },
        },
  )
  if (kind === "prelude") {
    const prelude = buildStaticPrelude(allowEval)
    const st = vm.eval(prelude, "<cryo-prelude>")
    if (st !== CRYO_STATUS.COMPLETED) {
      throw new Error(`Cryo prelude initialization failed: ${vm.resultText()}`)
    }
  }
  vm.gc()
  const snap = new Uint8Array(vm.rawMemoryView())
  baselineCache.set(key, snap)
  return snap
}

export function getRawBaselineLinearMemory(
  maxMemoryBytes: number,
  maxStackBytes: number,
  wasmPath?: string,
): Uint8Array {
  return baselineImage(
    "raw",
    maxMemoryBytes,
    maxStackBytes,
    false,
    wasmPath,
    "boot",
  )
}

export function getBaselineLinearMemory(
  maxMemoryBytes: number,
  maxStackBytes: number,
  allowEval = false,
  wasmPath?: string,
): Uint8Array {
  return baselineImage(
    "prelude",
    maxMemoryBytes,
    maxStackBytes,
    allowEval,
    wasmPath,
    "boot",
  )
}

function memoryDigest(image: Uint8Array) {
  return createHash("sha256").update(image).digest("hex")
}

export interface CryoWasmVmOptions {
  readonly maxMemoryBytes?: number
  readonly maxStackBytes?: number
  readonly allowEval?: boolean
  readonly wasmPath?: string
  readonly interruptFlag?: Int32Array
  readonly shouldInterrupt?: () => boolean
  readonly onCall?: (call: PendingHostCall) => void
  readonly onSyncCall?: (name: string, args: string) => string | undefined
  readonly maxConsoleBytes?: number
  readonly clockMs?: () => number
  readonly randomFill?: (buf: Uint8Array) => void
}

export class CryoWasmVm {
  readonly wasmSha256: string
  readonly maxMemoryBytes: number
  readonly maxStackBytes: number
  readonly allowEval: boolean
  private readonly baselineKind: "prelude" | "raw"
  private readonly memory: WebAssembly.Memory
  private readonly exports: CryoWasmExports
  private readonly pendingCalls: Map<number, PendingHostCall>
  private readonly consoleEntries: Array<ConsoleEntry> = []
  private readonly maxConsoleBytes: number
  private consoleBytes = 0
  private activeCpuMs = 0
  private readonly interruptFlag?: Int32Array
  private readonly shouldInterruptCallback?: () => boolean
  private interrupted = false
  private modules?: CryoModuleIdentity

  private constructor(params: {
    wasmSha256: string
    maxMemoryBytes: number
    maxStackBytes: number
    allowEval: boolean
    baselineKind: "prelude" | "raw"
    memory: WebAssembly.Memory
    exports: CryoWasmExports
    interruptFlag?: Int32Array
    shouldInterrupt?: () => boolean
    maxConsoleBytes: number
    pendingCalls: Map<number, PendingHostCall>
    consoleEntries: Array<ConsoleEntry>
    activeCpuMs: number
  }) {
    this.wasmSha256 = params.wasmSha256
    this.maxMemoryBytes = params.maxMemoryBytes
    this.maxStackBytes = params.maxStackBytes
    this.allowEval = params.allowEval
    this.baselineKind = params.baselineKind
    this.memory = params.memory
    this.exports = params.exports
    this.interruptFlag = params.interruptFlag
    this.shouldInterruptCallback = params.shouldInterrupt
    this.maxConsoleBytes = params.maxConsoleBytes
    this.pendingCalls = params.pendingCalls
    this.consoleEntries = params.consoleEntries
    this.activeCpuMs = params.activeCpuMs
    for (const e of params.consoleEntries) {
      this.consoleBytes += textEncoder.encode(e.text).byteLength
    }
  }

  private static instantiate(params: {
    loaded: ReturnType<typeof loadCryoWasm>
    initialPages: number
    maximumPages: number
    interruptCheck: () => number
    onCall: (call: PendingHostCall) => void
    onSyncCall?: (name: string, args: string) => string | undefined
    onConsole: (entry: ConsoleEntry) => void
    clockMs: () => number
    randomFill: (buf: Uint8Array) => void
  }) {
    const memory = new WebAssembly.Memory({
      initial: params.initialPages,
      maximum: params.maximumPages,
    })

    const readStr = (ptr: number, len: number) =>
      textDecoder.decode(new Uint8Array(memory.buffer, ptr, len))

    let boundExports: CryoWasmExports | null = null
    const writeSyncOutput = (
      text: string,
      outPtrAddr: number,
      outLenAddr: number,
    ): void => {
      const encoded = textEncoder.encode(text)
      if (encoded.byteLength === 0) {
        const view = new DataView(memory.buffer)
        view.setUint32(outPtrAddr, 0, true)
        view.setUint32(outLenAddr, 0, true)
        return
      }
      const ptr = boundExports ? boundExports.cryo_alloc(encoded.byteLength) : 0
      if (ptr === 0) {
        throw new RangeError("Cryo WASM out of memory allocating sync result")
      }
      new Uint8Array(memory.buffer, ptr, encoded.byteLength).set(encoded)
      const view = new DataView(memory.buffer)
      view.setUint32(outPtrAddr, ptr >>> 0, true)
      view.setUint32(outLenAddr, encoded.byteLength >>> 0, true)
    }

    const imports: WebAssembly.Imports = {
      env: {
        memory,
        cryo_should_interrupt: () => params.interruptCheck(),
        cryo_on_call: (
          callId: number,
          toolPtr: number,
          toolLen: number,
          argsPtr: number,
          argsLen: number,
        ) => {
          params.onCall({
            callId: callId >>> 0,
            tool: readStr(toolPtr, toolLen),
            argsJson: readStr(argsPtr, argsLen),
          })
        },
        cryo_on_sync_call: (
          namePtr: number,
          nameLen: number,
          argsPtr: number,
          argsLen: number,
          outPtrAddr: number,
          outLenAddr: number,
        ) => {
          if (!params.onSyncCall) {
            writeSyncOutput(
              "Host sync calls are not enabled on this Cryo VM",
              outPtrAddr,
              outLenAddr,
            )
            return -1
          }
          const name = readStr(namePtr, nameLen)
          const args = readStr(argsPtr, argsLen)
          try {
            const result = params.onSyncCall(name, args)
            if (result === undefined) return 0
            writeSyncOutput(result, outPtrAddr, outLenAddr)
            return 1
          } catch (cause) {
            const message =
              cause instanceof Error ? cause.message : String(cause)
            writeSyncOutput(message, outPtrAddr, outLenAddr)
            return -1
          }
        },
        cryo_on_console: (level: number, msgPtr: number, msgLen: number) => {
          params.onConsole({
            level: CONSOLE_LEVELS[level] ?? "log",
            text: readStr(msgPtr, msgLen),
          })
        },
      },
      wasi_snapshot_preview1: {
        clock_time_get: (
          _clockId: number,
          _precision: bigint,
          outPtr: number,
        ) => {
          const ns = BigInt(Math.floor(params.clockMs())) * 1_000_000n
          new DataView(memory.buffer).setBigUint64(outPtr, ns, true)
          return 0
        },
        random_get: (bufPtr: number, bufLen: number) => {
          params.randomFill(new Uint8Array(memory.buffer, bufPtr, bufLen))
          return 0
        },
        // Strictly confined: no filesystem/stdio/env/process capabilities
        fd_write: () => 8, // EBADF
        fd_close: () => 8,
        fd_seek: () => 8,
        fd_fdstat_get: () => 8,
        proc_exit: (code: number) => {
          throw new Error(`Cryo WASM exited unexpectedly with code ${code}`)
        },
      },
    }

    const instance = new WebAssembly.Instance(params.loaded.module, imports)
    const exports = bindWasmExports(instance.exports)
    boundExports = exports
    return {
      memory,
      exports,
    }
  }

  static createColdUnprimed(options: CryoWasmVmOptions = {}): CryoWasmVm {
    const loaded = loadCryoWasm(options.wasmPath)
    const maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES
    const maxStackBytes = options.maxStackBytes ?? DEFAULT_MAX_STACK_BYTES
    const allowEval = options.allowEval === true
    const maxConsoleBytes = options.maxConsoleBytes ?? 256 * 1024
    const maximumPages = Math.max(
      MIN_MEMORY_PAGES + 4,
      Math.ceil((maxMemoryBytes + 2 * 1024 * 1024) / WASM_PAGE_BYTES),
    )

    const pendingCalls = new Map<number, PendingHostCall>()
    const consoleEntries: Array<ConsoleEntry> = []
    let vmRef: CryoWasmVm | null = null

    const { memory, exports } = CryoWasmVm.instantiate({
      loaded,
      initialPages: MIN_MEMORY_PAGES,
      maximumPages,
      interruptCheck: () => vmRef?.checkInterrupt() ?? 0,
      onCall: (call) => {
        pendingCalls.set(call.callId, call)
        options.onCall?.(call)
      },
      onSyncCall: options.onSyncCall,
      onConsole: (entry) => vmRef?.pushConsole(entry),
      clockMs: options.clockMs ?? (() => Date.now()),
      randomFill: options.randomFill ?? ((buf) => randomFillSync(buf)),
    })

    exports._initialize()
    const rc = exports.cryo_init(maxMemoryBytes, maxStackBytes)
    if (rc !== 0) {
      throw new Error(`cryo_init failed with code ${rc}`)
    }

    const vm = new CryoWasmVm({
      wasmSha256: loaded.sha256,
      maxMemoryBytes,
      maxStackBytes,
      allowEval,
      baselineKind: "raw",
      memory,
      exports,
      interruptFlag: options.interruptFlag,
      shouldInterrupt: options.shouldInterrupt,
      maxConsoleBytes,
      pendingCalls,
      consoleEntries,
      activeCpuMs: 0,
    })
    vmRef = vm
    return vm
  }

  /**
   * Fast-boots a bare confined QuickJS-NG VM without Cryo's standalone prelude
   * (clones the cached initialized QuickJS-NG baseline memory). Intended for
   * embedders supplying their own guest runtime wrapper and sync/async bridges.
   */
  static createRaw(options: CryoWasmVmOptions = {}): CryoWasmVm {
    const loaded = loadCryoWasm(options.wasmPath)
    const maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES
    const maxStackBytes = options.maxStackBytes ?? DEFAULT_MAX_STACK_BYTES
    const allowEval = options.allowEval === true
    const maxConsoleBytes = options.maxConsoleBytes ?? 256 * 1024

    const baseline = getRawBaselineLinearMemory(
      maxMemoryBytes,
      maxStackBytes,
      options.wasmPath,
    )
    const baselinePages = baseline.byteLength / WASM_PAGE_BYTES
    const maximumPages = Math.max(
      baselinePages,
      MIN_MEMORY_PAGES + 4,
      Math.ceil((maxMemoryBytes + 2 * 1024 * 1024) / WASM_PAGE_BYTES),
    )

    const pendingCalls = new Map<number, PendingHostCall>()
    const consoleEntries: Array<ConsoleEntry> = []
    let vmRef: CryoWasmVm | null = null

    const { memory, exports } = CryoWasmVm.instantiate({
      loaded,
      initialPages: Math.max(MIN_MEMORY_PAGES, baselinePages),
      maximumPages,
      interruptCheck: () => vmRef?.checkInterrupt() ?? 0,
      onCall: (call) => {
        pendingCalls.set(call.callId, call)
        options.onCall?.(call)
      },
      onSyncCall: options.onSyncCall,
      onConsole: (entry) => vmRef?.pushConsole(entry),
      clockMs: options.clockMs ?? (() => Date.now()),
      randomFill: options.randomFill ?? ((buf) => randomFillSync(buf)),
    })

    new Uint8Array(memory.buffer).set(baseline)

    const vm = new CryoWasmVm({
      wasmSha256: loaded.sha256,
      maxMemoryBytes,
      maxStackBytes,
      allowEval,
      baselineKind: "raw",
      memory,
      exports,
      interruptFlag: options.interruptFlag,
      shouldInterrupt: options.shouldInterrupt,
      maxConsoleBytes,
      pendingCalls,
      consoleEntries,
      activeCpuMs: 0,
    })
    vmRef = vm
    return vm
  }

  /**
   * Fast-boots a fresh confined VM by cloning the pre-warmed baseline linear
   * memory (QuickJS-NG + static Cryo prelude already initialized).
   */
  static createFresh(options: CryoWasmVmOptions = {}): CryoWasmVm {
    const loaded = loadCryoWasm(options.wasmPath)
    const maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES
    const maxStackBytes = options.maxStackBytes ?? DEFAULT_MAX_STACK_BYTES
    const allowEval = options.allowEval === true
    const maxConsoleBytes = options.maxConsoleBytes ?? 256 * 1024

    const baseline = getBaselineLinearMemory(
      maxMemoryBytes,
      maxStackBytes,
      allowEval,
      options.wasmPath,
    )
    const baselinePages = baseline.byteLength / WASM_PAGE_BYTES
    const maximumPages = Math.max(
      baselinePages,
      MIN_MEMORY_PAGES + 4,
      Math.ceil((maxMemoryBytes + 2 * 1024 * 1024) / WASM_PAGE_BYTES),
    )

    const pendingCalls = new Map<number, PendingHostCall>()
    const consoleEntries: Array<ConsoleEntry> = []
    let vmRef: CryoWasmVm | null = null

    const { memory, exports } = CryoWasmVm.instantiate({
      loaded,
      initialPages: Math.max(MIN_MEMORY_PAGES, baselinePages),
      maximumPages,
      interruptCheck: () => vmRef?.checkInterrupt() ?? 0,
      onCall: (call) => {
        pendingCalls.set(call.callId, call)
        options.onCall?.(call)
      },
      onSyncCall: options.onSyncCall,
      onConsole: (entry) => vmRef?.pushConsole(entry),
      clockMs: options.clockMs ?? (() => Date.now()),
      randomFill: options.randomFill ?? ((buf) => randomFillSync(buf)),
    })

    new Uint8Array(memory.buffer).set(baseline)

    const vm = new CryoWasmVm({
      wasmSha256: loaded.sha256,
      maxMemoryBytes,
      maxStackBytes,
      allowEval,
      baselineKind: "prelude",
      memory,
      exports,
      interruptFlag: options.interruptFlag,
      shouldInterrupt: options.shouldInterrupt,
      maxConsoleBytes,
      pendingCalls,
      consoleEntries,
      activeCpuMs: 0,
    })
    vmRef = vm
    return vm
  }

  static fromBytes(
    snapshotBytes: Uint8Array,
    options: Omit<
      CryoWasmVmOptions,
      "maxMemoryBytes" | "maxStackBytes" | "allowEval"
    > & {
      readonly moduleHostSha256?: string
      readonly moduleGraphSha256?: string
    } = {},
  ): RestoredWasmVm {
    const { header, payload } = decodeSnapshotEnvelope(snapshotBytes)
    const wasmPath = snapshotEngine(header.wasmSha256, options.wasmPath)
    if (
      header.modules?.hostSha256 !== options.moduleHostSha256 ||
      (options.moduleGraphSha256 !== undefined &&
        options.moduleGraphSha256 !== header.modules?.graphSha256)
    )
      throw new Error("Incompatible Cryo module graph or host exports")
    const loaded = loadCryoWasm(wasmPath)
    if (header.wasmSha256 !== loaded.sha256) {
      throw new Error(
        `Snapshot wasmSha256 mismatch: snapshot expects ${header.wasmSha256.slice(0, 12)}, runtime has ${loaded.sha256.slice(0, 12)}`,
      )
    }

    const baselineKind = header.baselineKind ?? "prelude"
    const portable = header.codec === "zstd-delta-v2"
    if (header.delta && !portable)
      throw new Error(
        "This older Cryo delta has no verifiable memory baseline. Keep the snapshot and journal, review prior effects, and restore a matching full checkpoint before continuing.",
      )
    const compressed = header.codec === "gzip" ? "gzip" : "zstd"
    let restoredMemory = decompressBytes(payload, compressed)
    if (portable) {
      const baseline = baselineImage(
        baselineKind,
        header.maxMemoryBytes,
        header.maxStackBytes,
        header.allowEval,
        wasmPath,
        "delta-v2",
      )
      restoredMemory = xorDelta(restoredMemory, baseline)
    }
    if (portable && memoryDigest(restoredMemory) !== header.memorySha256)
      throw new Error("Cryo could not verify the restored memory image")

    if (restoredMemory.byteLength !== header.memoryPages * WASM_PAGE_BYTES) {
      throw new Error(
        `Snapshot memory size mismatch: expected ${header.memoryPages * WASM_PAGE_BYTES}, got ${restoredMemory.byteLength}`,
      )
    }

    const maximumPages = Math.max(
      header.memoryPages,
      MIN_MEMORY_PAGES + 4,
      Math.ceil((header.maxMemoryBytes + 2 * 1024 * 1024) / WASM_PAGE_BYTES),
    )

    const pendingCalls = new Map<number, PendingHostCall>(
      header.pendingCalls.map((call) => [call.callId, call]),
    )
    const consoleEntries: Array<ConsoleEntry> = [...header.consoleEntries]
    let vmRef: CryoWasmVm | null = null

    const { memory, exports } = CryoWasmVm.instantiate({
      loaded,
      initialPages: Math.max(MIN_MEMORY_PAGES, header.memoryPages),
      maximumPages,
      interruptCheck: () => vmRef?.checkInterrupt() ?? 0,
      onCall: (call) => {
        pendingCalls.set(call.callId, call)
        options.onCall?.(call)
      },
      onSyncCall: options.onSyncCall,
      onConsole: (entry) => vmRef?.pushConsole(entry),
      clockMs: options.clockMs ?? (() => Date.now()),
      randomFill: options.randomFill ?? ((buf) => randomFillSync(buf)),
    })

    // IMPORTANT: Copy linear memory AFTER WebAssembly.Instance creation so active
    // data segments from instantiation are overwritten with the exact live snapshot.
    // Do NOT call _initialize() on restore — libc & QuickJS are already initialized inside the snapshot.
    if (memory.buffer.byteLength < restoredMemory.byteLength) {
      const deltaPages =
        (restoredMemory.byteLength - memory.buffer.byteLength) / WASM_PAGE_BYTES
      memory.grow(deltaPages)
    }
    new Uint8Array(memory.buffer).set(restoredMemory)

    const vm = new CryoWasmVm({
      wasmSha256: loaded.sha256,
      maxMemoryBytes: header.maxMemoryBytes,
      maxStackBytes: header.maxStackBytes,
      allowEval: header.allowEval,
      baselineKind,
      memory,
      exports,
      interruptFlag: options.interruptFlag,
      shouldInterrupt: options.shouldInterrupt,
      maxConsoleBytes: options.maxConsoleBytes ?? 256 * 1024,
      pendingCalls,
      consoleEntries,
      activeCpuMs: header.activeCpuMs,
    })
    vmRef = vm
    vm.modules = header.modules
    return { vm, header }
  }

  private checkInterrupt(): number {
    if (this.interrupted) return 1
    if (this.interruptFlag && Atomics.load(this.interruptFlag, 0) !== 0) {
      this.interrupted = true
      return 1
    }
    if (this.shouldInterruptCallback?.()) {
      this.interrupted = true
      return 1
    }
    return 0
  }

  private pushConsole(entry: ConsoleEntry): void {
    const bytes = textEncoder.encode(entry.text).byteLength
    if (this.consoleBytes + bytes > this.maxConsoleBytes) return
    this.consoleBytes += bytes
    this.consoleEntries.push(entry)
  }

  requestInterrupt(): void {
    this.interrupted = true
  }

  rawMemoryView(): Uint8Array {
    return new Uint8Array(this.memory.buffer)
  }

  private writeUtf8(text: string): WasmUtf8Slice {
    const encoded = textEncoder.encode(text)
    if (encoded.byteLength === 0) return { ptr: 0, len: 0 }
    const ptr = this.exports.cryo_alloc(encoded.byteLength)
    if (ptr === 0) throw new RangeError("Cryo WASM out of memory")
    new Uint8Array(this.memory.buffer, ptr, encoded.byteLength).set(encoded)
    return { ptr, len: encoded.byteLength }
  }

  eval(code: string, filename = "program.ts"): CryoStatusCode {
    return this.evaluate(code, filename, "script")
  }

  evalModules(plan: CryoModulePlan): CryoStatusCode {
    if (this.modules || this.allowEval)
      throw new Error(
        "A module graph needs a fresh VM with dynamic code disabled",
      )
    validateModulePlan(plan)
    if (
      this.baselineKind === "raw" &&
      this.eval("(()=>{" + disableDynamicCode() + "})()", "cryo:policy") !==
        CRYO_STATUS.COMPLETED
    )
      throw new Error("Cryo could not disable dynamic code")
    this.modules = { ...plan.identity }
    for (const { name, source } of plan.modules) {
      const status = this.evaluate(source, name, "definition")
      if (status !== CRYO_STATUS.COMPLETED) return status
    }
    return this.evaluate(plan.launcher, "cryo:entry", "entry")
  }

  private evaluate(
    code: string,
    filename: string,
    kind: "script" | "definition" | "entry",
  ): CryoStatusCode {
    const c = this.writeUtf8(code)
    const f = this.writeUtf8(filename)
    const t0 = performance.now()
    try {
      return toStatusCode(
        kind === "script"
          ? this.exports.cryo_eval(c.ptr, c.len, f.ptr, f.len)
          : this.exports.cryo_module(
              c.ptr,
              c.len,
              f.ptr,
              f.len,
              kind === "entry" ? 1 : 0,
            ),
      )
    } finally {
      this.activeCpuMs += performance.now() - t0
      if (c.ptr) this.exports.cryo_free(c.ptr)
      if (f.ptr) this.exports.cryo_free(f.ptr)
    }
  }

  resolveCall(
    callId: number,
    value: { readonly hasValue: boolean; readonly json?: string },
  ): CryoStatusCode {
    this.pendingCalls.delete(callId)

    const payload =
      value.hasValue && value.json !== undefined
        ? this.writeUtf8(value.json)
        : { ptr: 0, len: 0 }
    const t0 = performance.now()
    try {
      const rc = this.exports.cryo_resolve_call(
        callId,
        value.hasValue ? 1 : 0,
        payload.ptr,
        payload.len,
      )
      if (rc < 0) {
        throw new Error(`cryo_resolve_call(${callId}) failed with code ${rc}`)
      }
      return toStatusCode(rc)
    } finally {
      this.activeCpuMs += performance.now() - t0
      if (payload.ptr) this.exports.cryo_free(payload.ptr)
    }
  }

  resolveCallString(callId: number, value: string | undefined): CryoStatusCode {
    this.pendingCalls.delete(callId)

    const payload =
      value !== undefined ? this.writeUtf8(value) : { ptr: 0, len: 0 }
    const t0 = performance.now()
    try {
      const rc = this.exports.cryo_resolve_call(
        callId,
        value !== undefined ? 2 : 0,
        payload.ptr,
        payload.len,
      )
      if (rc < 0) {
        throw new Error(`cryo_resolve_call(${callId}) failed with code ${rc}`)
      }
      return toStatusCode(rc)
    } finally {
      this.activeCpuMs += performance.now() - t0
      if (payload.ptr) this.exports.cryo_free(payload.ptr)
    }
  }

  drainJobs(): CryoStatusCode {
    const t0 = performance.now()
    try {
      return toStatusCode(this.exports.cryo_drain_jobs())
    } finally {
      this.activeCpuMs += performance.now() - t0
    }
  }

  rejectCall(callId: number, message: string): CryoStatusCode {
    this.pendingCalls.delete(callId)

    const m = this.writeUtf8(message)
    const t0 = performance.now()
    try {
      const rc = this.exports.cryo_reject_call(callId, m.ptr, m.len)
      if (rc < 0) {
        throw new Error(`cryo_reject_call(${callId}) failed with code ${rc}`)
      }
      return toStatusCode(rc)
    } finally {
      this.activeCpuMs += performance.now() - t0
      if (m.ptr) this.exports.cryo_free(m.ptr)
    }
  }

  gc(): void {
    this.exports.cryo_gc()
  }

  status(): CryoStatusCode {
    return toStatusCode(this.exports.cryo_status())
  }

  resultText(): string {
    const ptr = this.exports.cryo_result_ptr()
    const len = this.exports.cryo_result_len()
    if (ptr === 0 || len === 0) return ""
    return textDecoder.decode(new Uint8Array(this.memory.buffer, ptr, len))
  }

  getPendingCalls(): ReadonlyArray<PendingHostCall> {
    return [...this.pendingCalls.values()]
  }

  getConsoleEntries(): ReadonlyArray<ConsoleEntry> {
    return [...this.consoleEntries]
  }

  getActiveCpuMs(): number {
    return this.activeCpuMs
  }

  getMemoryUsedBytes(): number {
    return this.exports.cryo_memory_used() >>> 0
  }

  getLinearMemoryBytes(): number {
    return this.memory.buffer.byteLength
  }

  toBytes(options?: {
    readonly useDelta?: boolean
    readonly metadata?: CryoJsonObject
    readonly wasmPath?: string
  }): Uint8Array {
    this.gc()
    const raw = new Uint8Array(this.memory.buffer)
    const useDelta = options?.useDelta ?? true
    const wasmPath = snapshotEngine(this.wasmSha256, options?.wasmPath)
    if (useDelta && loadCryoWasm(wasmPath).sha256 !== this.wasmSha256)
      throw new Error("Cannot form a delta against a different Cryo engine")
    const toCompress = useDelta
      ? xorDelta(
          raw,
          baselineImage(
            this.baselineKind,
            this.maxMemoryBytes,
            this.maxStackBytes,
            this.allowEval,
            wasmPath,
            "delta-v2",
          ),
        )
      : raw
    const { codec, data } = compressBytes(toCompress)

    const header: SnapshotHeader = {
      version: 1,
      modules: this.modules,
      wasmSha256: this.wasmSha256,
      memoryPages: raw.byteLength / WASM_PAGE_BYTES,
      maxMemoryBytes: this.maxMemoryBytes,
      maxStackBytes: this.maxStackBytes,
      allowEval: this.allowEval,
      codec: useDelta ? "zstd-delta-v2" : codec,
      memorySha256: useDelta ? memoryDigest(raw) : undefined,
      delta: useDelta,
      baselineKind: this.baselineKind,
      rawMemoryBytes: raw.byteLength,
      pendingCalls: [...this.pendingCalls.values()],
      consoleEntries: [...this.consoleEntries],
      activeCpuMs: this.activeCpuMs,
      ...(options?.metadata ? { metadata: options.metadata } : {}),
    }
    return encodeSnapshotEnvelope(header, data)
  }
}

export function encodeSnapshotEnvelope(
  header: SnapshotHeader,
  payload: Uint8Array,
): Uint8Array {
  const headerBytes = textEncoder.encode(JSON.stringify(header))
  const out = new Uint8Array(
    CRYO_MAGIC.byteLength + 4 + headerBytes.byteLength + payload.byteLength,
  )
  out.set(CRYO_MAGIC, 0)
  new DataView(out.buffer).setUint32(
    CRYO_MAGIC.byteLength,
    headerBytes.byteLength,
    true,
  )
  out.set(headerBytes, CRYO_MAGIC.byteLength + 4)
  out.set(payload, CRYO_MAGIC.byteLength + 4 + headerBytes.byteLength)
  return out
}

export function decodeSnapshotEnvelope(
  bytes: Uint8Array,
): DecodedSnapshotEnvelope {
  if (bytes.byteLength < CRYO_MAGIC.byteLength + 4) {
    throw new Error("Invalid Cryo snapshot: truncated header")
  }
  for (let i = 0; i < CRYO_MAGIC.byteLength; i++) {
    if (bytes[i] !== CRYO_MAGIC[i]) {
      throw new Error("Invalid Cryo snapshot: bad magic header")
    }
  }
  const headerLen = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getUint32(CRYO_MAGIC.byteLength, true)
  const headerStart = CRYO_MAGIC.byteLength + 4
  const payloadStart = headerStart + headerLen
  if (payloadStart > bytes.byteLength) {
    throw new Error("Invalid Cryo snapshot: header length exceeds buffer")
  }
  const header = decodeSnapshotHeader(
    textDecoder.decode(bytes.subarray(headerStart, payloadStart)),
  )
  if (
    header.rawMemoryBytes !== header.memoryPages * WASM_PAGE_BYTES ||
    (header.codec === "zstd-delta-v2"
      ? !header.delta || !header.memorySha256
      : header.memorySha256 !== undefined)
  )
    throw new Error("Invalid Cryo snapshot memory description")
  return {
    header,
    payload: bytes.subarray(payloadStart),
  }
}

export function inspectSnapshot(bytes: Uint8Array): SnapshotHeader {
  return decodeSnapshotEnvelope(bytes).header
}
