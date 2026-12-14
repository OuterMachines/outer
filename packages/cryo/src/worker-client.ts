import type { CryoModulePlan } from "#cryo/module-plan"
import type { CryoJsonObject } from "#cryo/json"
import type { SnapshotHeader } from "#cryo/wasm-engine"
import type {
  WorkerRequest,
  WorkerResponse,
  WorkerSettlement,
  WorkerVmState,
} from "#cryo/worker-entry"

export class CryoTimeoutError extends Error {
  readonly activeCpuMs: number
  readonly timeoutMs: number

  constructor(timeoutMs: number, activeCpuMs: number) {
    super(
      `Cryo execution exceeded active CPU budget (${timeoutMs} ms; used ~${Math.round(activeCpuMs)} ms)`,
    )
    this.name = "CryoTimeoutError"
    this.timeoutMs = timeoutMs
    this.activeCpuMs = activeCpuMs
  }
}

export class CryoAbortedError extends Error {
  constructor(message = "Cryo execution was aborted") {
    super(message)
    this.name = "CryoAbortedError"
  }
}

export interface WorkerClientOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export class CryoWorkerClient {
  private readonly worker: Worker
  private readonly interruptSab: SharedArrayBuffer
  private readonly interruptFlag: Int32Array
  private readonly timeoutMs: number | undefined
  private readonly signal: AbortSignal | undefined
  private nextId = 1
  private closed = false
  private lastState: WorkerVmState | null = null
  private inflight: {
    readonly id: number
    readonly resolve: (res: Extract<WorkerResponse, { ok: true }>) => void
    readonly reject: (err: Error) => void
    readonly cleanup: () => void
  } | null = null

  private constructor(options: WorkerClientOptions) {
    this.worker = new Worker(
      new URL("./worker-entry.ts", import.meta.url).href,
      { type: "module" },
    )
    this.interruptSab = new SharedArrayBuffer(4)
    this.interruptFlag = new Int32Array(this.interruptSab)
    this.timeoutMs = options.timeoutMs
    this.signal = options.signal

    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const res = event.data
      const cur = this.inflight
      if (!cur || cur.id !== res.id) return
      this.inflight = null
      cur.cleanup()
      if (!res.ok) {
        const err = new Error(res.error.message)
        err.name = res.error.name
        if (res.error.stack) err.stack = res.error.stack
        cur.reject(err)
        return
      }
      this.lastState = res.state
      cur.resolve(res)
    }

    this.worker.onerror = (event: ErrorEvent) => {
      const cur = this.inflight
      this.inflight = null
      cur?.cleanup()
      this.close()
      cur?.reject(new Error(event.message || "Cryo worker crashed"))
    }
  }

  static async createFresh(
    options: WorkerClientOptions & {
      readonly maxMemoryBytes?: number
      readonly maxStackBytes?: number
      readonly allowEval?: boolean
      readonly maxConsoleBytes?: number
      readonly wasmPath?: string
    } = {},
  ): Promise<{
    readonly client: CryoWorkerClient
    readonly state: WorkerVmState
  }> {
    const client = new CryoWorkerClient(options)
    const res = await client.send(
      {
        id: client.nextId++,
        kind: "initFresh",
        maxMemoryBytes: options.maxMemoryBytes,
        maxStackBytes: options.maxStackBytes,
        allowEval: options.allowEval,
        maxConsoleBytes: options.maxConsoleBytes,
        wasmPath: options.wasmPath,
        interruptSab: client.interruptSab,
      },
      false,
    )
    return { client, state: res.state }
  }

  static async fromBytes(
    snapshotBytes: Uint8Array,
    options: WorkerClientOptions & {
      readonly maxConsoleBytes?: number
      readonly wasmPath?: string
      readonly moduleHostSha256?: string
    } = {},
  ): Promise<{
    readonly client: CryoWorkerClient
    readonly state: WorkerVmState
    readonly header: SnapshotHeader
  }> {
    const client = new CryoWorkerClient(options)
    try {
      const res = await client.send(
        {
          id: client.nextId++,
          kind: "initFromBytes",
          snapshotBytes,
          moduleHostSha256: options.moduleHostSha256,
          maxConsoleBytes: options.maxConsoleBytes,
          wasmPath: options.wasmPath,
          interruptSab: client.interruptSab,
        },
        false,
      )
      if (!res.header) {
        throw new Error("Cryo worker did not return snapshot header on restore")
      }
      return { client, state: res.state, header: res.header }
    } catch (error) {
      client.close()
      throw error
    }
  }

  private send(
    req: WorkerRequest,
    chargeCpuBudget: boolean,
  ): Promise<Extract<WorkerResponse, { ok: true }>> {
    if (this.closed) {
      return Promise.reject(new Error("Cryo worker is closed"))
    }
    if (this.inflight) {
      return Promise.reject(
        new Error("Cryo worker already has an operation in flight"),
      )
    }
    if (this.signal?.aborted) {
      this.close()
      return Promise.reject(new CryoAbortedError())
    }

    return new Promise((resolve, reject) => {
      let budgetTimer: ReturnType<typeof setTimeout> | undefined
      let hardKillTimer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      let aborted = false
      const stepStartedAt = performance.now()

      const triggerInterrupt = (reason: "timeout" | "abort") => {
        if (reason === "timeout") timedOut = true
        else aborted = true
        Atomics.store(this.interruptFlag, 0, 1)
        hardKillTimer = setTimeout(() => {
          const cur = this.inflight
          if (!cur || cur.id !== req.id) return
          this.inflight = null
          cleanup()
          this.close()
          if (timedOut) {
            const used =
              (this.lastState?.activeCpuMs ?? 0) +
              (performance.now() - stepStartedAt)
            reject(new CryoTimeoutError(this.timeoutMs ?? 0, used))
          } else {
            reject(new CryoAbortedError())
          }
        }, 60)
      }

      const onAbort = () => triggerInterrupt("abort")

      const cleanup = () => {
        if (budgetTimer !== undefined) clearTimeout(budgetTimer)
        if (hardKillTimer !== undefined) clearTimeout(hardKillTimer)
        this.signal?.removeEventListener("abort", onAbort)
      }

      this.signal?.addEventListener("abort", onAbort, { once: true })

      if (chargeCpuBudget && this.timeoutMs !== undefined) {
        const used = this.lastState?.activeCpuMs ?? 0
        const remaining = this.timeoutMs - used
        if (remaining <= 0) {
          cleanup()
          this.close()
          reject(new CryoTimeoutError(this.timeoutMs, used))
          return
        }
        budgetTimer = setTimeout(
          () => triggerInterrupt("timeout"),
          Math.max(1, Math.ceil(remaining)),
        )
      }

      this.inflight = {
        id: req.id,
        resolve: (res) => {
          if (timedOut) {
            this.close()
            reject(
              new CryoTimeoutError(this.timeoutMs ?? 0, res.state.activeCpuMs),
            )
            return
          }
          if (aborted) {
            this.close()
            reject(new CryoAbortedError())
            return
          }
          resolve(res)
        },
        reject,
        cleanup,
      }

      this.worker.postMessage(req)
    })
  }

  async eval(
    code: string | CryoModulePlan,
    filename: string,
  ): Promise<WorkerVmState> {
    const res = await this.send(
      { id: this.nextId++, kind: "eval", code, filename },
      true,
    )
    return res.state
  }

  async resolveCall(
    callId: number,
    value: { readonly hasValue: boolean; readonly json?: string },
  ): Promise<WorkerVmState> {
    const res = await this.send(
      {
        id: this.nextId++,
        kind: "resolveCall",
        callId,
        hasValue: value.hasValue,
        json: value.json,
      },
      true,
    )
    return res.state
  }

  async rejectCall(callId: number, message: string): Promise<WorkerVmState> {
    const res = await this.send(
      { id: this.nextId++, kind: "rejectCall", callId, message },
      true,
    )
    return res.state
  }

  async settleBatch(
    settlements: ReadonlyArray<WorkerSettlement>,
  ): Promise<WorkerVmState> {
    const res = await this.send(
      { id: this.nextId++, kind: "settleBatch", settlements },
      true,
    )
    return res.state
  }

  async toBytes(options?: {
    readonly useDelta?: boolean
    readonly metadata?: CryoJsonObject
    readonly wasmPath?: string
  }): Promise<{ readonly bytes: Uint8Array; readonly state: WorkerVmState }> {
    const res = await this.send(
      {
        id: this.nextId++,
        kind: "toBytes",
        useDelta: options?.useDelta,
        metadata: options?.metadata,
        wasmPath: options?.wasmPath,
      },
      false,
    )
    if (!res.bytes) {
      throw new Error("Cryo worker did not return snapshot bytes")
    }
    return { bytes: res.bytes, state: res.state }
  }

  getState(): WorkerVmState | null {
    return this.lastState
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    Atomics.store(this.interruptFlag, 0, 1)
    this.worker.terminate()
  }
}
