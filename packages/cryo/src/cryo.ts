import {
  standaloneModules,
  moduleHostFingerprint,
  type CryoModuleGraph,
  type CryoHostModules,
} from "#cryo/modules"
import type { CryoModulePlan } from "#cryo/module-plan"
import { Schema } from "effect"
import {
  buildWrappedProgramScript,
  INTERNAL_PAUSE_TOOL,
  INTERNAL_VALUE_GET_TOOL,
  INTERNAL_VALUE_PUT_TOOL,
} from "#cryo/bootstrap"
import {
  createMemoryValueStore,
  digestArgsJson,
  flattenHostCatalog,
  recordPrivateFault,
  type CryoHostMap,
  type DurabilityJournal,
  type DurableOutcome,
  type ExternalValueStore,
  type PrivateFault,
} from "#cryo/host"
import {
  decodeJsonString,
  decodeJsonValue,
  type CryoJsonValue,
  type CryoStore,
} from "#cryo/json"
import { CryoSyntaxError, prepareCryoSource } from "#cryo/source-prep"
import {
  CRYO_STATUS,
  inspectSnapshot,
  type ConsoleEntry,
  type PendingHostCall,
} from "#cryo/wasm-engine"
import {
  CryoAbortedError,
  CryoTimeoutError,
  CryoWorkerClient,
} from "#cryo/worker-client"
import type { WorkerSettlement, WorkerVmState } from "#cryo/worker-entry"

export interface StoreWrite {
  readonly key: string
  readonly deleted: boolean
  readonly value?: CryoJsonValue
}

export interface CryoErrorDetail {
  readonly name: string
  readonly message: string
  readonly stack?: string
  readonly code:
    | "syntax"
    | "runtime"
    | "oom"
    | "timeout"
    | "aborted"
    | "snapshot"
}

export interface CryoRunOptions {
  readonly host?: CryoHostMap
  readonly hostModules?: CryoHostModules
  readonly input?: CryoJsonValue
  readonly filename?: string
  readonly maxMemoryBytes?: number
  readonly maxStackBytes?: number
  readonly maxConsoleBytes?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly allowEval?: boolean
  readonly store?: CryoStore
  readonly journal?: DurabilityJournal
  readonly values?: ExternalValueStore
  readonly useDeltaSnapshots?: boolean
  readonly wasmPath?: string
  readonly onConsole?: (entry: ConsoleEntry) => void
  readonly onCheckpoint?: (
    snapshot: Uint8Array,
    info: {
      readonly reason: "before_durable_call" | "after_durable_call"
      readonly callId: number
      readonly tool: string
    },
  ) => void | Promise<void>
}

export interface CryoResumeOptions extends Omit<
  CryoRunOptions,
  "maxMemoryBytes" | "maxStackBytes" | "filename" | "allowEval"
> {
  readonly pauseAnswer?: unknown
  readonly hasPauseAnswer?: boolean
  readonly pauseError?: string
}

export interface CryoBaseResult {
  readonly console: ReadonlyArray<ConsoleEntry>
  readonly activeCpuMs: number
  readonly memoryUsedBytes: number
  readonly linearMemoryBytes: number
  readonly faults: ReadonlyArray<PrivateFault>
}

export interface CryoCompletedResult extends CryoBaseResult {
  readonly status: "completed"
  readonly hasValue: boolean
  readonly value: CryoJsonValue | undefined
  readonly storeWrites: ReadonlyArray<StoreWrite>
}

export interface CryoPausedResult extends CryoBaseResult {
  readonly status: "paused"
  readonly pause: {
    readonly callId: number
    readonly payload: CryoJsonValue
  }
  readonly snapshot: Uint8Array
}

export interface CryoErrorResult extends CryoBaseResult {
  readonly status: "error"
  readonly error: CryoErrorDetail
}

export type CryoResult =
  | CryoCompletedResult
  | CryoPausedResult
  | CryoErrorResult

const VmErrorSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  stack: Schema.optionalKey(Schema.String),
})
const decodeVmError = Schema.decodeUnknownSync(
  Schema.fromJsonString(VmErrorSchema),
)

const StoreWriteSchema = Schema.Struct({
  key: Schema.String,
  deleted: Schema.Boolean,
  value: Schema.optionalKey(Schema.Json),
})

const CompletionEnvelopeSchema = Schema.Struct({
  hasValue: Schema.optionalKey(Schema.Boolean),
  value: Schema.optionalKey(Schema.Json),
  storeWrites: Schema.optionalKey(Schema.Array(StoreWriteSchema)),
})
const decodeCompletionEnvelope = Schema.decodeUnknownSync(
  Schema.fromJsonString(CompletionEnvelopeSchema),
)

interface ParsedCompletionEnvelope {
  readonly hasValue: boolean
  readonly value: CryoJsonValue | undefined
  readonly storeWrites: ReadonlyArray<StoreWrite>
}

function parseVmError(resultText: string): CryoErrorDetail {
  try {
    const parsed = decodeVmError(resultText)
    const name = parsed.name || "Error"
    const message = parsed.message || "Script execution failed"
    const isOom =
      /out of memory/i.test(message) ||
      (name === "InternalError" && /memory/i.test(message))
    return {
      name,
      message,
      code: isOom ? "oom" : "runtime",
      ...(parsed.stack !== undefined ? { stack: parsed.stack } : undefined),
    }
  } catch {
    return {
      name: "Error",
      message: resultText || "Script execution failed",
      code: /out of memory/i.test(resultText) ? "oom" : "runtime",
    }
  }
}

function parseCompletionEnvelope(resultText: string): ParsedCompletionEnvelope {
  if (!resultText) {
    return { hasValue: false, value: undefined, storeWrites: [] }
  }
  const parsed = decodeCompletionEnvelope(resultText)
  return {
    hasValue: parsed.hasValue === true,
    value: parsed.hasValue ? parsed.value : undefined,
    storeWrites: parsed.storeWrites ?? [],
  }
}

const FORBIDDEN_STORE_KEYS = new Set(["__proto__", "constructor", "prototype"])

function applyStoreWrites(
  target: CryoStore | undefined,
  writes: ReadonlyArray<StoreWrite>,
): void {
  if (!target) return
  for (const w of writes) {
    if (FORBIDDEN_STORE_KEYS.has(w.key)) continue
    if (w.deleted) {
      delete target[w.key]
    } else if (w.value !== undefined) {
      target[w.key] = w.value
    }
  }
}

async function driveSession(params: {
  readonly client: CryoWorkerClient
  readonly initialState: WorkerVmState
  readonly options: CryoRunOptions
  readonly pauseResolution?: {
    readonly hasAnswer?: boolean
    readonly answer?: unknown
    readonly error?: string
  }
}): Promise<CryoResult> {
  const { client, options } = params
  const catalog = flattenHostCatalog(options.host ?? {})
  const values = options.values ?? createMemoryValueStore()
  const faults: Array<PrivateFault> = []
  const abortController = new AbortController()
  const onParentAbort = () => abortController.abort()
  options.signal?.addEventListener("abort", onParentAbort, { once: true })

  let state = params.initialState
  let emittedConsoleCount = state.consoleEntries.length

  const flushConsole = (nextState: WorkerVmState) => {
    if (!options.onConsole) return
    for (
      let i = emittedConsoleCount;
      i < nextState.consoleEntries.length;
      i++
    ) {
      options.onConsole(nextState.consoleEntries[i]!)
    }
    emittedConsoleCount = nextState.consoleEntries.length
  }

  const baseMetrics = (s: WorkerVmState): CryoBaseResult => ({
    console: s.consoleEntries,
    activeCpuMs: s.activeCpuMs,
    memoryUsedBytes: s.memoryUsedBytes,
    linearMemoryBytes: s.linearMemoryBytes,
    faults,
  })

  try {
    // If resuming from a pause() call, resolve or reject that pause call first
    if (params.pauseResolution) {
      const pauseCall = state.pendingCalls.find(
        (c) => c.tool === INTERNAL_PAUSE_TOOL,
      )
      if (pauseCall) {
        if (params.pauseResolution.error !== undefined) {
          state = await client.rejectCall(
            pauseCall.callId,
            params.pauseResolution.error,
          )
        } else {
          const hasValue =
            params.pauseResolution.hasAnswer ??
            params.pauseResolution.answer !== undefined
          state = await client.resolveCall(pauseCall.callId, {
            hasValue,
            json: hasValue
              ? JSON.stringify(params.pauseResolution.answer)
              : undefined,
          })
        }
        flushConsole(state)
      }
    }

    while (state.status === CRYO_STATUS.PENDING) {
      const pending = state.pendingCalls
      if (pending.length === 0) {
        return {
          status: "error",
          ...baseMetrics(state),
          error: {
            name: "Error",
            message:
              "Script suspended with no pending host calls (unresolved promise)",
            code: "runtime",
          },
        }
      }

      // First resolve any non-pause calls that can run concurrently (e.g. Promise.all)
      const pauseCall = pending.find((c) => c.tool === INTERNAL_PAUSE_TOOL)
      const runnable = pending.filter((c) => c.tool !== INTERNAL_PAUSE_TOOL)

      if (runnable.length === 0 && pauseCall) {
        const snap = await client.toBytes({
          useDelta: options.useDeltaSnapshots ?? true,
          wasmPath: options.wasmPath,
        })
        state = snap.state
        const payload =
          pauseCall.argsJson.length > 0
            ? decodeJsonValue(pauseCall.argsJson)
            : null
        return {
          status: "paused",
          ...baseMetrics(state),
          pause: {
            callId: pauseCall.callId,
            payload,
          },
          snapshot: snap.bytes,
        }
      }

      if (options.onCheckpoint) {
        const firstDurable = runnable.find(
          (call) =>
            catalog.byName.get(call.tool)?.definition.kind === "durableFn",
        )
        if (firstDurable) {
          const snap = await client.toBytes({
            useDelta: options.useDeltaSnapshots ?? true,
            wasmPath: options.wasmPath,
          })
          state = snap.state
          await options.onCheckpoint(snap.bytes, {
            reason: "before_durable_call",
            callId: firstDurable.callId,
            tool: firstDurable.tool,
          })
        }
      }

      // Execute all runnable pending calls concurrently (supports Promise.all fan-out!)
      const outcomes = await Promise.all(
        runnable.map(
          async (
            call,
          ): Promise<{
            readonly call: PendingHostCall
            readonly outcome: DurableOutcome
            readonly wasDurable: boolean
          }> => {
            // Built-in external value handles
            if (call.tool === INTERNAL_VALUE_PUT_TOOL) {
              try {
                const input = decodeJsonValue(call.argsJson)
                const handle = await values.put(input)
                return {
                  call,
                  wasDurable: false,
                  outcome: {
                    ok: true,
                    hasValue: true,
                    json: JSON.stringify(handle),
                  },
                }
              } catch (err) {
                const { publicMessage } = recordPrivateFault(faults, {
                  callId: call.callId,
                  tool: call.tool,
                  error: err,
                })
                return {
                  call,
                  wasDurable: false,
                  outcome: { ok: false, message: publicMessage },
                }
              }
            }

            if (call.tool === INTERNAL_VALUE_GET_TOOL) {
              try {
                const handle = decodeJsonString(call.argsJson)
                const val = await values.get(handle)
                return {
                  call,
                  wasDurable: false,
                  outcome: {
                    ok: true,
                    hasValue: val !== undefined,
                    json: val === undefined ? undefined : JSON.stringify(val),
                  },
                }
              } catch (err) {
                const { publicMessage } = recordPrivateFault(faults, {
                  callId: call.callId,
                  tool: call.tool,
                  error: err,
                })
                return {
                  call,
                  wasDurable: false,
                  outcome: { ok: false, message: publicMessage },
                }
              }
            }

            const resolved = catalog.byName.get(call.tool)
            if (!resolved) {
              return {
                call,
                wasDurable: false,
                outcome: {
                  ok: false,
                  message: `Unknown host tool: ${call.tool}`,
                },
              }
            }

            const isDurable = resolved.definition.kind === "durableFn"
            const journal = options.journal

            if (isDurable && journal) {
              const argsDigest = digestArgsJson(call.argsJson)
              let intendResult
              try {
                intendResult = await journal.intend({
                  callId: call.callId,
                  tool: call.tool,
                  argsDigest,
                })
              } catch (err) {
                const { publicMessage } = recordPrivateFault(faults, {
                  callId: call.callId,
                  tool: call.tool,
                  error: err,
                })
                return {
                  call,
                  wasDurable: true,
                  outcome: {
                    ok: false,
                    message: `Refused to run durable tool "${call.tool}" because intent could not be recorded: ${publicMessage}`,
                  },
                }
              }

              if (intendResult.status === "replayed") {
                return {
                  call,
                  wasDurable: true,
                  outcome: intendResult.outcome,
                }
              }

              if (intendResult.status === "in_flight_ambiguous") {
                return {
                  call,
                  wasDurable: true,
                  outcome: {
                    ok: false,
                    message: `Durable tool "${call.tool}" (call ${call.callId}) was already started before a crash and never settled; refusing to re-run automatically.`,
                  },
                }
              }
            }

            let outcome: DurableOutcome
            try {
              const input =
                call.argsJson.length > 0 ? JSON.parse(call.argsJson) : undefined
              const result = await resolved.definition.call(input, {
                callId: call.callId,
                tool: call.tool,
                signal: abortController.signal,
              })
              outcome = {
                ok: true,
                hasValue: result !== undefined,
                json: result === undefined ? undefined : JSON.stringify(result),
              }
            } catch (err) {
              if (abortController.signal.aborted) {
                return {
                  call,
                  wasDurable: isDurable,
                  outcome: {
                    ok: false,
                    message: "Cryo execution was aborted",
                  },
                }
              }
              const { publicMessage } = recordPrivateFault(faults, {
                callId: call.callId,
                tool: call.tool,
                error: err,
              })
              outcome = { ok: false, message: publicMessage }
            }

            if (isDurable && journal) {
              await journal.settle(call.callId, outcome)
            }

            return { call, wasDurable: isDurable, outcome }
          },
        ),
      )

      if (abortController.signal.aborted) {
        throw new CryoAbortedError()
      }

      // Feed outcomes back into the VM in batched Worker hops, splitting only at
      // durable calls when an onCheckpoint hook needs an intermediate snapshot.
      const batch: Array<WorkerSettlement> = []
      const flushBatch = async () => {
        if (batch.length === 0) return
        const toSend = batch.splice(0, batch.length)
        state = await client.settleBatch(toSend)
        flushConsole(state)
      }

      for (const item of outcomes) {
        if (state.status !== CRYO_STATUS.PENDING) break
        batch.push(
          item.outcome.ok
            ? {
                kind: "resolve",
                callId: item.call.callId,
                hasValue: item.outcome.hasValue,
                json: item.outcome.json,
              }
            : {
                kind: "reject",
                callId: item.call.callId,
                message: item.outcome.message,
              },
        )

        if (item.wasDurable && options.onCheckpoint) {
          await flushBatch()
          if (state.status === CRYO_STATUS.PENDING) {
            const snap = await client.toBytes({
              useDelta: options.useDeltaSnapshots ?? true,
              wasmPath: options.wasmPath,
            })
            state = snap.state
            await options.onCheckpoint(snap.bytes, {
              reason: "after_durable_call",
              callId: item.call.callId,
              tool: item.call.tool,
            })
          }
        }
      }
      if (state.status === CRYO_STATUS.PENDING) {
        await flushBatch()
      }
    }

    if (state.status === CRYO_STATUS.COMPLETED) {
      const envelope = parseCompletionEnvelope(state.resultText)
      applyStoreWrites(options.store, envelope.storeWrites)
      return {
        status: "completed",
        ...baseMetrics(state),
        hasValue: envelope.hasValue,
        value: envelope.value,
        storeWrites: envelope.storeWrites,
      }
    }

    return {
      status: "error",
      ...baseMetrics(state),
      error: parseVmError(state.resultText),
    }
  } catch (err) {
    const latest = client.getState() ?? state
    if (err instanceof CryoTimeoutError) {
      return {
        status: "error",
        ...baseMetrics(latest),
        error: {
          name: err.name,
          message: err.message,
          code: "timeout",
        },
      }
    }
    if (err instanceof CryoAbortedError) {
      return {
        status: "error",
        ...baseMetrics(latest),
        error: {
          name: err.name,
          message: err.message,
          code: "aborted",
        },
      }
    }
    return {
      status: "error",
      ...baseMetrics(latest),
      error: {
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
        code: "runtime",
      },
    }
  } finally {
    options.signal?.removeEventListener("abort", onParentAbort)
    abortController.abort()
    client.close()
  }
}

async function startCryo(
  code: string | CryoModuleGraph,
  options: CryoRunOptions,
): Promise<CryoResult> {
  const filename = options.filename ?? "program.ts"
  let wrapped: string | CryoModulePlan
  try {
    const catalog = flattenHostCatalog(options.host ?? {})
    if (typeof code === "string") {
      wrapped = buildWrappedProgramScript({
        jsCode: prepareCryoSource(code, filename),
        catalog,
        initialStore: options.store,
      })
    } else {
      if (options.allowEval)
        throw new TypeError(
          "Modules require dynamic code evaluation to be disabled",
        )
      wrapped = standaloneModules(code, {
        catalog,
        store: options.store,
        hostModules: options.hostModules,
        input: options.input,
      })
    }
  } catch (err) {
    return {
      status: "error",
      console: [],
      activeCpuMs: 0,
      memoryUsedBytes: 0,
      linearMemoryBytes: 0,
      faults: [],
      error: {
        name: err instanceof Error ? err.name : "SyntaxError",
        message: err instanceof Error ? err.message : String(err),
        code: "syntax",
      },
    }
  }

  let client: CryoWorkerClient | null = null
  let initialState: WorkerVmState
  try {
    const created = await CryoWorkerClient.createFresh({
      maxMemoryBytes: options.maxMemoryBytes,
      maxStackBytes: options.maxStackBytes,
      allowEval: options.allowEval,
      maxConsoleBytes: options.maxConsoleBytes,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      wasmPath: options.wasmPath,
    })
    client = created.client
    initialState = await client.eval(wrapped, filename)
  } catch (err) {
    const latest = client?.getState()
    client?.close()
    if (err instanceof CryoTimeoutError) {
      return {
        status: "error",
        console: latest?.consoleEntries ?? [],
        activeCpuMs: err.activeCpuMs,
        memoryUsedBytes: latest?.memoryUsedBytes ?? 0,
        linearMemoryBytes: latest?.linearMemoryBytes ?? 0,
        faults: [],
        error: { name: err.name, message: err.message, code: "timeout" },
      }
    }
    if (err instanceof CryoAbortedError) {
      return {
        status: "error",
        console: latest?.consoleEntries ?? [],
        activeCpuMs: latest?.activeCpuMs ?? 0,
        memoryUsedBytes: latest?.memoryUsedBytes ?? 0,
        linearMemoryBytes: latest?.linearMemoryBytes ?? 0,
        faults: [],
        error: { name: err.name, message: err.message, code: "aborted" },
      }
    }
    return {
      status: "error",
      console: latest?.consoleEntries ?? [],
      activeCpuMs: latest?.activeCpuMs ?? 0,
      memoryUsedBytes: latest?.memoryUsedBytes ?? 0,
      linearMemoryBytes: latest?.linearMemoryBytes ?? 0,
      faults: [],
      error: {
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
        code: "runtime",
      },
    }
  }

  if (options.onConsole) {
    for (const entry of initialState.consoleEntries) {
      options.onConsole(entry)
    }
  }

  return driveSession({ client, initialState, options })
}

export const Cryo = {
  inspectSnapshot,
  run: (code: string, options: CryoRunOptions = {}) => startCryo(code, options),
  runModule: (graph: CryoModuleGraph, options: CryoRunOptions = {}) =>
    startCryo(graph, options),
  async resume(
    snapshotBytes: Uint8Array,
    options: CryoResumeOptions = {},
  ): Promise<CryoResult> {
    let client: CryoWorkerClient
    let initialState: WorkerVmState
    try {
      const saved = inspectSnapshot(snapshotBytes)
      const moduleHostSha256 = saved.modules
        ? moduleHostFingerprint(
            flattenHostCatalog(options.host ?? {}),
            options.hostModules,
          )
        : undefined
      if (saved.modules && saved.modules.hostSha256 !== moduleHostSha256)
        throw new Error(
          "Incompatible Cryo module host exports. Restore the matching host before resuming.",
        )
      const restored = await CryoWorkerClient.fromBytes(snapshotBytes, {
        moduleHostSha256,
        maxConsoleBytes: options.maxConsoleBytes,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        wasmPath: options.wasmPath,
      })
      client = restored.client
      initialState = restored.state
    } catch (err) {
      if (err instanceof CryoAbortedError) {
        return {
          status: "error",
          console: [],
          activeCpuMs: 0,
          memoryUsedBytes: 0,
          linearMemoryBytes: 0,
          faults: [],
          error: { name: err.name, message: err.message, code: "aborted" },
        }
      }
      if (err instanceof CryoTimeoutError) {
        return {
          status: "error",
          console: [],
          activeCpuMs: err.activeCpuMs,
          memoryUsedBytes: 0,
          linearMemoryBytes: 0,
          faults: [],
          error: { name: err.name, message: err.message, code: "timeout" },
        }
      }
      return {
        status: "error",
        console: [],
        activeCpuMs: 0,
        memoryUsedBytes: 0,
        linearMemoryBytes: 0,
        faults: [],
        error: {
          name: err instanceof Error ? err.name : "Error",
          message: err instanceof Error ? err.message : String(err),
          code: "snapshot",
        },
      }
    }

    const hasPauseResolution =
      options.pauseError !== undefined ||
      options.hasPauseAnswer === true ||
      options.pauseAnswer !== undefined

    return driveSession({
      client,
      initialState,
      options,
      ...(hasPauseResolution
        ? {
            pauseResolution: {
              hasAnswer: options.hasPauseAnswer,
              answer: options.pauseAnswer,
              error: options.pauseError,
            },
          }
        : {}),
    })
  },
} as const

export { CryoSyntaxError }
