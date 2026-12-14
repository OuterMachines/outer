import type { CryoModulePlan } from "#cryo/module-plan"
import type { CryoJsonObject } from "#cryo/json"
import {
  CRYO_STATUS,
  CryoWasmVm,
  type ConsoleEntry,
  type CryoStatusCode,
  type PendingHostCall,
  type SnapshotHeader,
} from "#cryo/wasm-engine"

export type WorkerSettlement =
  | {
      readonly kind: "resolve"
      readonly callId: number
      readonly hasValue: boolean
      readonly json?: string
    }
  | {
      readonly kind: "reject"
      readonly callId: number
      readonly message: string
    }

export type WorkerRequest =
  | {
      readonly id: number
      readonly kind: "initFresh"
      readonly maxMemoryBytes?: number
      readonly maxStackBytes?: number
      readonly allowEval?: boolean
      readonly maxConsoleBytes?: number
      readonly wasmPath?: string
      readonly interruptSab: SharedArrayBuffer
    }
  | {
      readonly id: number
      readonly kind: "initFromBytes"
      readonly snapshotBytes: Uint8Array
      readonly moduleHostSha256?: string
      readonly maxConsoleBytes?: number
      readonly wasmPath?: string
      readonly interruptSab: SharedArrayBuffer
    }
  | {
      readonly id: number
      readonly kind: "eval"
      readonly code: string | CryoModulePlan
      readonly filename: string
    }
  | {
      readonly id: number
      readonly kind: "resolveCall"
      readonly callId: number
      readonly hasValue: boolean
      readonly json?: string
    }
  | {
      readonly id: number
      readonly kind: "rejectCall"
      readonly callId: number
      readonly message: string
    }
  | {
      readonly id: number
      readonly kind: "settleBatch"
      readonly settlements: ReadonlyArray<WorkerSettlement>
    }
  | {
      readonly id: number
      readonly kind: "toBytes"
      readonly useDelta?: boolean
      readonly metadata?: CryoJsonObject
      readonly wasmPath?: string
    }

export interface WorkerVmState {
  readonly status: CryoStatusCode
  readonly pendingCalls: ReadonlyArray<PendingHostCall>
  readonly consoleEntries: ReadonlyArray<ConsoleEntry>
  readonly activeCpuMs: number
  readonly memoryUsedBytes: number
  readonly linearMemoryBytes: number
  readonly resultText: string
}

export type WorkerResponse =
  | {
      readonly id: number
      readonly ok: true
      readonly state: WorkerVmState
      readonly bytes?: Uint8Array
      readonly header?: SnapshotHeader
    }
  | {
      readonly id: number
      readonly ok: false
      readonly error: {
        readonly name: string
        readonly message: string
        readonly stack?: string
      }
    }

declare const self: Worker

let vm: CryoWasmVm | null = null

function snapshotState(instance: CryoWasmVm): WorkerVmState {
  return {
    status: instance.status(),
    pendingCalls: instance.getPendingCalls(),
    consoleEntries: instance.getConsoleEntries(),
    activeCpuMs: instance.getActiveCpuMs(),
    memoryUsedBytes: instance.getMemoryUsedBytes(),
    linearMemoryBytes: instance.getLinearMemoryBytes(),
    resultText: instance.resultText(),
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data
  try {
    switch (req.kind) {
      case "initFresh": {
        const interruptFlag = new Int32Array(req.interruptSab)
        vm = CryoWasmVm.createFresh({
          maxMemoryBytes: req.maxMemoryBytes,
          maxStackBytes: req.maxStackBytes,
          allowEval: req.allowEval,
          maxConsoleBytes: req.maxConsoleBytes,
          wasmPath: req.wasmPath,
          interruptFlag,
        })
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
        }
        self.postMessage(res)
        return
      }
      case "initFromBytes": {
        const interruptFlag = new Int32Array(req.interruptSab)
        const restored = CryoWasmVm.fromBytes(req.snapshotBytes, {
          moduleHostSha256: req.moduleHostSha256,
          maxConsoleBytes: req.maxConsoleBytes,
          wasmPath: req.wasmPath,
          interruptFlag,
        })
        vm = restored.vm
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
          header: restored.header,
        }
        self.postMessage(res)
        return
      }
      case "eval": {
        if (!vm) throw new Error("Cryo worker VM not initialized")
        if (typeof req.code === "string") vm.eval(req.code, req.filename)
        else vm.evalModules(req.code)
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
        }
        self.postMessage(res)
        return
      }
      case "resolveCall": {
        if (!vm) throw new Error("Cryo worker VM not initialized")
        vm.resolveCall(req.callId, {
          hasValue: req.hasValue,
          json: req.json,
        })
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
        }
        self.postMessage(res)
        return
      }
      case "rejectCall": {
        if (!vm) throw new Error("Cryo worker VM not initialized")
        vm.rejectCall(req.callId, req.message)
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
        }
        self.postMessage(res)
        return
      }
      case "settleBatch": {
        if (!vm) throw new Error("Cryo worker VM not initialized")
        for (const item of req.settlements) {
          if (vm.status() !== CRYO_STATUS.PENDING) break
          if (item.kind === "resolve") {
            vm.resolveCall(item.callId, {
              hasValue: item.hasValue,
              json: item.json,
            })
          } else {
            vm.rejectCall(item.callId, item.message)
          }
        }
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
        }
        self.postMessage(res)
        return
      }
      case "toBytes": {
        if (!vm) throw new Error("Cryo worker VM not initialized")
        const bytes = vm.toBytes({
          useDelta: req.useDelta,
          metadata: req.metadata,
          wasmPath: req.wasmPath,
        })
        const res: WorkerResponse = {
          id: req.id,
          ok: true,
          state: snapshotState(vm),
          bytes,
        }
        self.postMessage(res)
        return
      }
    }
  } catch (err) {
    const res: WorkerResponse = {
      id: req.id,
      ok: false,
      error: {
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      },
    }
    self.postMessage(res)
  }
}
