import type { TaskValuesHost } from "@outer/services/execution-surface/runtime"
import { Schema } from "effect"

export type ToolProgramValueStore = {
  readonly load: (executionId: string, key: string) => string | undefined
  readonly store: (executionId: string, key: string, serialized: string) => void
  readonly end: (executionId: string) => void
  readonly seed?: (
    values: Readonly<Record<string, Schema.Json>>,
  ) => Promise<void>
}

export type TaskValueStore = ToolProgramValueStore & {
  readonly ready: () => Promise<void>
  readonly seed: (
    values: Readonly<Record<string, Schema.Json>>,
  ) => Promise<void>
  readonly settle: (executionId: string, ended: boolean) => Promise<void>
}

type UnacknowledgedWrite = {
  readonly executionId: string
  readonly key: string
  readonly serialized: string
  readonly readers: Set<string>
}

type Refusal = {
  readonly cause: unknown
  readonly stored: Set<string>
  readonly read: Set<string>
}

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

function describeCause(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function describeKeys(keys: Set<string>) {
  return [...keys].sort().join(", ")
}

function describeRefusal(refusal: Refusal) {
  const reasons: Array<string> = []
  if (refusal.stored.size > 0)
    reasons.push(
      `The program's stored values ${describeKeys(refusal.stored)} were not kept`,
    )
  if (refusal.read.size > 0)
    reasons.push(
      `The stored values ${describeKeys(refusal.read)} this program read before the host kept them were not kept`,
    )
  return `${reasons.join("; ")}: ${describeCause(refusal.cause)}`
}

export function makeTaskValueStore(host?: TaskValuesHost): TaskValueStore {
  const kept = new Map<string, string>()
  const latest = new Map<string, UnacknowledgedWrite>()
  const unacknowledged = new Set<UnacknowledgedWrite>()
  const live = new Set<string>()
  const refused = new Map<string, Refusal>()
  let loading: Promise<void> | undefined
  let persisted: Promise<void> = Promise.resolve()

  const enqueue = (operation: () => Promise<void>) => {
    const next = persisted.then(operation)
    persisted = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const ready = () => {
    loading ??= enqueue(async () => {
      if (!host) return
      const reloaded = new Map<string, string>()
      const listed = await host.invoke({ operation: "keys" })
      if (listed.operation !== "keys")
        throw new Error("The Task's stored values could not be listed.")
      for (const key of listed.keys) {
        const loaded = await host.invoke({ operation: "load", key })
        if (loaded.operation !== "load" || loaded.key !== key)
          throw new Error(`The stored value ${key} could not be read.`)
        if (loaded.found)
          reloaded.set(key, JSON.stringify(loaded.value ?? null))
      }
      kept.clear()
      for (const [key, serialized] of reloaded) kept.set(key, serialized)
    }).catch((cause: unknown) => {
      loading = undefined
      throw cause
    })
    return loading
  }

  const seed = (values: Readonly<Record<string, Schema.Json>>) => {
    loading = enqueue(async () => {
      kept.clear()
      for (const [key, value] of Object.entries(values))
        kept.set(key, JSON.stringify(value))
    })
    return loading
  }

  const refusalOf = (executionId: string, cause: unknown) => {
    if (!live.has(executionId)) return undefined
    const existing = refused.get(executionId)
    if (existing) return existing
    const refusal: Refusal = { cause, stored: new Set(), read: new Set() }
    refused.set(executionId, refusal)
    return refusal
  }

  const refuse = (cause: unknown) => {
    for (const write of unacknowledged) {
      refusalOf(write.executionId, cause)?.stored.add(write.key)
      for (const reader of write.readers)
        refusalOf(reader, cause)?.read.add(write.key)
    }
    unacknowledged.clear()
    latest.clear()
    loading = undefined
  }

  const load = (executionId: string, key: string) => {
    const write = latest.get(key)
    if (!write) return kept.get(key)
    if (write.executionId !== executionId) {
      live.add(executionId)
      write.readers.add(executionId)
    }
    return write.serialized
  }

  const MAX_STORED_KEYS = 256
  const MAX_STORED_VALUE_BYTES = 256 * 1024
  const MAX_UNACKNOWLEDGED_WRITES = 128

  const store = (executionId: string, key: string, serialized: string) => {
    const refusal = refused.get(executionId)
    if (refusal)
      throw new Error(
        `The program's stored values could not be kept (${describeCause(refusal.cause)}), so ${key} was not stored.`,
      )
    if (!/^[^{}\s]{1,128}$/u.test(key)) {
      throw new Error(
        `store(key, value) requires a non-empty key without whitespace or braces.`,
      )
    }
    if (Buffer.byteLength(serialized, "utf8") > MAX_STORED_VALUE_BYTES) {
      throw new Error(
        `store(${key}, value) exceeded the maximum stored value size of ${MAX_STORED_VALUE_BYTES} bytes.`,
      )
    }
    if (
      !kept.has(key) &&
      !latest.has(key) &&
      kept.size + latest.size >= MAX_STORED_KEYS
    ) {
      throw new Error(
        `store() exceeded the maximum of ${MAX_STORED_KEYS} stored keys.`,
      )
    }
    const value = decodeJson(serialized)
    if (!host) {
      kept.set(key, serialized)
      return
    }
    if (unacknowledged.size >= MAX_UNACKNOWLEDGED_WRITES) {
      throw new Error(
        `store() exceeded the maximum of ${MAX_UNACKNOWLEDGED_WRITES} pending writes.`,
      )
    }
    live.add(executionId)
    const write: UnacknowledgedWrite = {
      executionId,
      key,
      serialized,
      readers: new Set(),
    }
    latest.set(key, write)
    unacknowledged.add(write)
    void enqueue(async () => {
      if (!unacknowledged.has(write)) return
      if (!live.has(executionId)) {
        unacknowledged.delete(write)
        if (latest.get(key) === write) latest.delete(key)
        return
      }
      try {
        const stored = await host.invoke({ operation: "store", key, value })
        if (stored.operation !== "store" || stored.key !== key)
          throw new Error(`The stored value ${key} was not kept.`)
        kept.set(key, serialized)
        unacknowledged.delete(write)
        if (latest.get(key) === write) latest.delete(key)
      } catch (cause) {
        refuse(cause)
      }
    })
  }

  const end = (executionId: string) => {
    live.delete(executionId)
    refused.delete(executionId)
  }

  const settle = async (executionId: string, ended: boolean) => {
    await persisted
    const refusal = refused.get(executionId)
    if (ended) end(executionId)
    if (!refusal) return
    throw new Error(
      ended
        ? describeRefusal(refusal)
        : `${describeRefusal(refusal)}. Execution ${executionId} is still running and will end as failed.`,
    )
  }

  return { load, store, end, ready, seed, settle }
}
