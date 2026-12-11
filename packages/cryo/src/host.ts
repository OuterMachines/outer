import { createHash, randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import type { CryoJsonObject, CryoJsonValue } from "#cryo/json"

export interface CryoToolDefinition<TInput = unknown, TOutput = unknown> {
  readonly kind: "fn" | "durableFn"
  readonly description: string
  readonly inputSchema?: CryoJsonObject
  readonly call: (
    input: TInput,
    ctx: CryoToolContext,
  ) => TOutput | Promise<TOutput>
}

export interface CryoNamespaceDefinition {
  readonly kind: "namespace"
  readonly description?: string
  readonly instructions?: string
  readonly tools: Readonly<Record<string, CryoToolDefinition<any, any>>>
}

export type CryoHostEntry =
  | CryoToolDefinition<any, any>
  | CryoNamespaceDefinition

export type CryoHostMap = Readonly<Record<string, CryoHostEntry>>

export interface CryoToolContext {
  readonly callId: number
  readonly tool: string
  readonly signal: AbortSignal
}

export class CryoPublicError extends Error {
  readonly isCryoPublicError = true

  constructor(message: string) {
    super(message)
    this.name = "CryoPublicError"
  }
}

export const Host = {
  fn<TInput = unknown, TOutput = unknown>(spec: {
    readonly description: string
    readonly inputSchema?: CryoJsonObject
    readonly call: (
      input: TInput,
      ctx: CryoToolContext,
    ) => TOutput | Promise<TOutput>
  }): CryoToolDefinition<TInput, TOutput> {
    return { kind: "fn", ...spec }
  },

  durableFn<TInput = unknown, TOutput = unknown>(spec: {
    readonly description: string
    readonly inputSchema?: CryoJsonObject
    readonly call: (
      input: TInput,
      ctx: CryoToolContext,
    ) => TOutput | Promise<TOutput>
  }): CryoToolDefinition<TInput, TOutput> {
    return { kind: "durableFn", ...spec }
  },

  namespace(spec: {
    readonly description?: string
    readonly instructions?: string
    readonly tools: Readonly<Record<string, CryoToolDefinition<any, any>>>
  }): CryoNamespaceDefinition {
    return { kind: "namespace", ...spec }
  },
} as const

export interface ResolvedTool {
  readonly name: string
  readonly namespace?: string
  readonly localName: string
  readonly definition: CryoToolDefinition<any, any>
}

export interface SerializedToolDescriptor {
  readonly name: string
  readonly namespace?: string
  readonly localName: string
  readonly description: string
  readonly durable: boolean
  readonly inputSchema?: CryoJsonObject
}

export interface SerializedNamespaceDescriptor {
  readonly name: string
  readonly description?: string
  readonly instructions?: string
  readonly tools: ReadonlyArray<string>
}

export interface FlattenedHostCatalog {
  readonly byName: ReadonlyMap<string, ResolvedTool>
  readonly descriptors: ReadonlyArray<SerializedToolDescriptor>
  readonly namespaces: ReadonlyArray<SerializedNamespaceDescriptor>
}

export function flattenHostCatalog(host: CryoHostMap): FlattenedHostCatalog {
  const byName = new Map<string, ResolvedTool>()
  const descriptors: Array<SerializedToolDescriptor> = []
  const namespaces: Array<SerializedNamespaceDescriptor> = []

  for (const [key, entry] of Object.entries(host)) {
    if (entry.kind === "namespace") {
      const toolNames: Array<string> = []
      for (const [localName, toolDef] of Object.entries(entry.tools)) {
        const fullName = `${key}.${localName}`
        toolNames.push(fullName)
        byName.set(fullName, {
          name: fullName,
          namespace: key,
          localName,
          definition: toolDef,
        })
        descriptors.push({
          name: fullName,
          namespace: key,
          localName,
          description: toolDef.description,
          durable: toolDef.kind === "durableFn",
          ...(toolDef.inputSchema ? { inputSchema: toolDef.inputSchema } : {}),
        })
      }
      const nsDescriptor: SerializedNamespaceDescriptor = {
        name: key,
        tools: toolNames,
        ...(entry.description !== undefined
          ? { description: entry.description }
          : undefined),
        ...(entry.instructions !== undefined
          ? { instructions: entry.instructions }
          : undefined),
      }
      namespaces.push(nsDescriptor)
    } else {
      byName.set(key, {
        name: key,
        localName: key,
        definition: entry,
      })
      descriptors.push({
        name: key,
        localName: key,
        description: entry.description,
        durable: entry.kind === "durableFn",
        ...(entry.inputSchema ? { inputSchema: entry.inputSchema } : {}),
      })
    }
  }

  return { byName, descriptors, namespaces }
}

/* ── Pre-call intend / settle durability journal ─────────────────────────── */

export type DurableOutcome =
  | { readonly ok: true; readonly hasValue: boolean; readonly json?: string }
  | { readonly ok: false; readonly message: string }

export interface DurableCallRecord {
  readonly callId: number
  readonly tool: string
  readonly argsDigest: string
  readonly intendedAt: string
  readonly outcome?: DurableOutcome
  readonly settledAt?: string
}

export type IntendResult =
  | { readonly status: "run" }
  | { readonly status: "replayed"; readonly outcome: DurableOutcome }
  | {
      readonly status: "in_flight_ambiguous"
      readonly record: DurableCallRecord
    }

export interface DurabilityJournal {
  readonly intend: (call: {
    readonly callId: number
    readonly tool: string
    readonly argsDigest: string
  }) => Promise<IntendResult> | IntendResult
  readonly settle: (
    callId: number,
    outcome: DurableOutcome,
  ) => Promise<void> | void
  readonly entries: () => ReadonlyArray<DurableCallRecord>
}

export function digestArgsJson(argsJson: string): string {
  return `sha256:${createHash("sha256").update(argsJson).digest("hex")}`
}

export function createMemoryJournal(): DurabilityJournal {
  const records = new Map<number, DurableCallRecord>()
  return {
    intend(call) {
      const existing = records.get(call.callId)
      if (existing) {
        if (
          existing.tool !== call.tool ||
          existing.argsDigest !== call.argsDigest
        ) {
          throw new Error(
            `Durable journal mismatch for call ${call.callId}: expected ${existing.tool} (${existing.argsDigest}), got ${call.tool} (${call.argsDigest})`,
          )
        }
        if (existing.outcome) {
          return { status: "replayed", outcome: existing.outcome }
        }
        return { status: "in_flight_ambiguous", record: existing }
      }
      records.set(call.callId, {
        callId: call.callId,
        tool: call.tool,
        argsDigest: call.argsDigest,
        intendedAt: new Date().toISOString(),
      })
      return { status: "run" }
    },
    settle(callId, outcome) {
      const existing = records.get(callId)
      if (!existing) return
      records.set(callId, {
        ...existing,
        outcome,
        settledAt: new Date().toISOString(),
      })
    },
    entries() {
      return [...records.values()].sort((a, b) => a.callId - b.callId)
    },
  }
}

const DurableOutcomeSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    hasValue: Schema.Boolean,
    json: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    message: Schema.String,
  }),
])

const DurableCallRecordSchema = Schema.Struct({
  callId: Schema.Number,
  tool: Schema.String,
  argsDigest: Schema.String,
  intendedAt: Schema.String,
  outcome: Schema.optionalKey(DurableOutcomeSchema),
  settledAt: Schema.optionalKey(Schema.String),
})

const decodeDurableCallRecords = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(DurableCallRecordSchema)),
)

export function createFileJournal(filePath: string): DurabilityJournal {
  const records = new Map<number, DurableCallRecord>()

  if (existsSync(filePath)) {
    const raw = readFileSync(filePath, "utf8").trim()
    if (raw.length > 0) {
      const parsed = decodeDurableCallRecords(raw)
      for (const rec of parsed) {
        records.set(rec.callId, rec)
      }
    }
  }

  const flush = () => {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const ordered = [...records.values()].sort((a, b) => a.callId - b.callId)
    const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(tmpPath, `${JSON.stringify(ordered, null, 2)}\n`, "utf8")
      renameSync(tmpPath, filePath)
    } catch (err) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // ignore cleanup errors
      }
      throw err
    }
  }

  return {
    intend(call) {
      const existing = records.get(call.callId)
      if (existing) {
        if (
          existing.tool !== call.tool ||
          existing.argsDigest !== call.argsDigest
        ) {
          throw new Error(
            `Durable journal mismatch for call ${call.callId}: expected ${existing.tool} (${existing.argsDigest}), got ${call.tool} (${call.argsDigest})`,
          )
        }
        if (existing.outcome) {
          return { status: "replayed", outcome: existing.outcome }
        }
        return { status: "in_flight_ambiguous", record: existing }
      }
      records.set(call.callId, {
        callId: call.callId,
        tool: call.tool,
        argsDigest: call.argsDigest,
        intendedAt: new Date().toISOString(),
      })
      flush()
      return { status: "run" }
    },
    settle(callId, outcome) {
      const existing = records.get(callId)
      if (!existing) return
      records.set(callId, {
        ...existing,
        outcome,
        settledAt: new Date().toISOString(),
      })
      flush()
    },
    entries() {
      return [...records.values()].sort((a, b) => a.callId - b.callId)
    },
  }
}

/* ── Out-of-VM external value handle store ───────────────────────────────── */

export interface ExternalValueStore {
  readonly put: (value: CryoJsonValue) => Promise<string> | string
  readonly get: (
    handle: string,
  ) => Promise<CryoJsonValue | undefined> | CryoJsonValue | undefined
  readonly has: (handle: string) => Promise<boolean> | boolean
}

export function createMemoryValueStore(): ExternalValueStore {
  const map = new Map<string, CryoJsonValue>()
  return {
    put(value) {
      const id = `cryo_val_${randomUUID().replace(/-/g, "").slice(0, 16)}`
      map.set(id, value)
      return id
    },
    get(handle) {
      if (!map.has(handle)) {
        throw new CryoPublicError(`Unknown value handle: ${handle}`)
      }
      return map.get(handle)
    },
    has(handle) {
      return map.has(handle)
    },
  }
}

/* ── Two-tier private fault tracking ─────────────────────────────────────── */

export interface PrivateFault {
  readonly faultRef: string
  readonly callId: number
  readonly tool: string
  readonly name: string
  readonly message: string
  readonly stack?: string
  readonly recordedAt: string
}

export interface RecordedPrivateFault {
  readonly publicMessage: string
  readonly fault: PrivateFault
}

export function recordPrivateFault(
  faults: Array<PrivateFault>,
  params: {
    readonly callId: number
    readonly tool: string
    readonly error: unknown
    readonly maxFaults?: number
  },
): RecordedPrivateFault {
  const faultRef = `flt_${randomUUID().replace(/-/g, "").slice(0, 12)}`
  const err = params.error
  const name = err instanceof Error ? err.name : "Error"
  const message = err instanceof Error ? err.message : String(err)
  const stack = err instanceof Error ? err.stack : undefined
  const fault: PrivateFault = {
    faultRef,
    callId: params.callId,
    tool: params.tool,
    name,
    message,
    recordedAt: new Date().toISOString(),
    ...(stack !== undefined ? { stack } : undefined),
  }
  const cap = params.maxFaults ?? 64
  if (faults.length >= cap) faults.shift()
  faults.push(fault)

  if (err instanceof CryoPublicError) {
    return { publicMessage: err.message, fault }
  }
  return {
    publicMessage: `Tool "${params.tool}" failed on host [${faultRef}]`,
    fault,
  }
}
