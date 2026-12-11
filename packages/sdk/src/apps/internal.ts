import type { AppEventType } from "@outer/gate/contracts/apps"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect, Predicate, Result } from "effect"
import { OuterGatewayResultMismatch } from "#gate/result-mismatch"
import type { OuterRegisteredEventType } from "#types.js"

export const DEFAULT_OUTER_GATEWAY = "http://127.0.0.1:4040"

export type AsyncJsonStore<T> = {
  get(): T | null | Promise<T | null>
  set(value: T): void | Promise<void>
  delete(): void | Promise<void>
}

export class OuterGatewayResponseError extends Error {
  readonly status: number
  readonly code?: string
  /** The gateway's typed refusal detail, when the refusing route published one. */
  readonly detail?: GatewayUnknownValue

  constructor(
    message: string,
    status: number,
    code?: string,
    detail?: GatewayUnknownValue,
  ) {
    super(message)
    this.name = "OuterGatewayResponseError"
    this.status = status
    this.code = code
    if (detail !== undefined) this.detail = detail
  }
}

export function createMemoryJsonStore<T>(): AsyncJsonStore<T> {
  let value: T | null = null
  return {
    get: () => value,
    set: (next) => {
      value = next
    },
    delete: () => {
      value = null
    },
  }
}

export function createLocalStorageJsonStore<T>(
  key: string,
  isValue: (value: GatewayUnknownValue) => value is T,
): AsyncJsonStore<T> | null {
  const storage = resolveLocalStorage()
  if (!storage) return null

  return {
    get: () => {
      const raw = storage.getItem(key)
      if (!raw) return null
      try {
        const parsed: GatewayUnknownValue = JSON.parse(raw)
        return isValue(parsed) ? parsed : null
      } catch {
        return null
      }
    },
    set: (value) => {
      storage.setItem(key, JSON.stringify(value))
    },
    delete: () => {
      storage.removeItem(key)
    },
  }
}

export function createAbortError(): Error {
  const error = new Error("The operation was aborted.")
  error.name = "AbortError"
  return error
}

export function throwIfAborted(signal?: AbortSignal): void {
  Result.getOrThrowWith(
    Effect.runSync(
      Effect.suspend(() =>
        signal?.aborted
          ? Effect.fail(signal.reason ?? createAbortError())
          : Effect.void,
      ).pipe(Effect.result),
    ),
    (cause) => cause,
  )
}

export function delayWithAbort(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError())

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeout)
      reject(createAbortError())
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export function createRequestId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`
}

export function normalizeOuterGateway(gateway: string | undefined): string {
  return normalizeOptionalString(gateway) ?? DEFAULT_OUTER_GATEWAY
}

export function normalizeOptionalString(
  value: string | null | undefined,
): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function gatewayFailureMessage(
  error: { readonly [key: PropertyKey]: GatewayUnknownValue } | undefined,
  data: GatewayUnknownValue,
  response: Response,
): string {
  if (error !== undefined && Predicate.isString(error.message))
    return error.message
  if (Predicate.isObject(data) && "message" in data)
    return Predicate.isString(data.message) ? data.message : ""
  return `${response.status} ${response.statusText}`
}

export async function parseGatewaySuccessResponse(
  response: Response,
): Promise<GatewayUnknownValue> {
  const parsed: GatewayUnknownValue = await response.json().catch(() => null)
  const payload = Predicate.isObject(parsed) ? parsed : undefined
  const error = Predicate.isObject(payload?.error) ? payload.error : undefined

  if (!response.ok) {
    const typedCode = Predicate.isString(payload?.code) ? payload.code : null
    throw new OuterGatewayResponseError(
      gatewayFailureMessage(error, payload?.data, response) ||
        "Outer request failed",
      response.status,
      typedCode ?? (Predicate.isString(error?.code) ? error.code : undefined),
      typedCode === null ? error?.detail : payload?.data,
    )
  }

  if (payload === undefined || payload.ok !== true) {
    throw new Error("Outer response was invalid")
  }

  return payload.data
}

function resolveLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function registeredEventType(
  operation: string,
  eventType: AppEventType,
): OuterRegisteredEventType {
  if (!eventType.appId || !eventType.connectionId) {
    throw new OuterGatewayResultMismatch({
      operation,
      message: "Outer event registration returned no app authority binding",
    })
  }
  return {
    type: eventType.type,
    displayName: eventType.displayName,
    description: eventType.description,
    schema: eventType.schema,
    appId: eventType.appId,
    connectionId: eventType.connectionId,
    createdAt: eventType.createdAt,
    updatedAt: eventType.updatedAt,
  }
}
