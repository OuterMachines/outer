import { Option, Predicate, Schema } from "effect"

import { plainObjectSchema } from "../../utils/records.js"
import type {
  RunnerAdditionalContextResult,
  RunnerMessageRecord,
  RunnerPromptSubmitBeforeHookResult,
  RunnerRunFinalizeBeforeHookEvent,
  RunnerRunFinalizeBeforeHookResult,
} from "../types/index.js"
import {
  RunnerAdditionalContextResultSchema,
  RunnerMessageRecordSchema,
  RunnerMessageWriteBeforeHookResultSchema,
  RunnerPermissionRequestBeforeHookResultSchema,
  RunnerPromptSubmitBeforeHookResultSchema,
  RunnerRunFinalizeBeforeHookResultSchema,
  RunnerRunOutputPatchSchema,
  RunnerServiceExecuteBeforeHookResultSchema,
  RunnerToolExecuteBeforeHookResultSchema,
} from "../types/index.js"

const decodeRecordOption = Schema.decodeUnknownOption(plainObjectSchema)
const decodeMessageRecordOption = Schema.decodeUnknownOption(
  RunnerMessageRecordSchema,
)
const decodeRunOutputPatchOption = Schema.decodeUnknownOption(
  RunnerRunOutputPatchSchema,
)
type PlainObject = Schema.Schema.Type<typeof plainObjectSchema>
type HookBoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

export const decodeToolExecuteBeforeHookResult = Schema.decodeUnknownOption(
  RunnerToolExecuteBeforeHookResultSchema,
)
export const decodePermissionRequestBeforeHookResult =
  Schema.decodeUnknownOption(RunnerPermissionRequestBeforeHookResultSchema)
export const decodeServiceExecuteBeforeHookResult = Schema.decodeUnknownOption(
  RunnerServiceExecuteBeforeHookResultSchema,
)
export const decodeMessageWriteBeforeHookResult = Schema.decodeUnknownOption(
  RunnerMessageWriteBeforeHookResultSchema,
)
export const decodeRunFinalizeBeforeHookResult = Schema.decodeUnknownOption(
  RunnerRunFinalizeBeforeHookResultSchema,
)
export const decodeAdditionalContextResult = Schema.decodeUnknownOption(
  RunnerAdditionalContextResultSchema,
)
export const decodePromptSubmitBeforeHookResult = Schema.decodeUnknownOption(
  RunnerPromptSubmitBeforeHookResultSchema,
)

export function readRecord(value: HookBoundaryValue): PlainObject | undefined {
  const result = decodeRecordOption(value)
  return Option.isSome(result) ? result.value : undefined
}

export function decodeOptional<T>(result: Option.Option<T>): T | undefined {
  return Option.isSome(result) ? result.value : undefined
}

export function isPromiseLike<Value>(
  value: Value,
): value is Value & PromiseLike<never> {
  return (
    (Predicate.isObject(value) || Predicate.isFunction(value)) &&
    value !== null &&
    "then" in value &&
    Predicate.isFunction(value.then)
  )
}

export function normalizeBlockReason(
  value: HookBoundaryValue,
): string | undefined {
  if (!Predicate.isString(value)) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeNonEmptyString(value: HookBoundaryValue): string | undefined {
  if (!Predicate.isString(value)) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeAdditionalContexts(value: HookBoundaryValue): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => normalizeNonEmptyString(entry))
    .filter((entry): entry is string => Boolean(entry))
}

export function appendResultAdditionalContexts(
  target: string[],
  result: RunnerAdditionalContextResult,
): void {
  const additionalContext = normalizeNonEmptyString(result.additionalContext)
  if (additionalContext) {
    target.push(additionalContext)
  }
  target.push(...normalizeAdditionalContexts(result.additionalContexts))
}

export function appendAdditionalContextsToPrompt(
  prompt: string,
  contexts: string[],
): string {
  const normalized = contexts
    .map((context) => context.trim())
    .filter((context) => context.length > 0)
  if (normalized.length === 0) return prompt

  return `${prompt}\n\n${normalized
    .map(
      (context) =>
        `<service-hook-context>\n${context}\n</service-hook-context>`,
    )
    .join("\n\n")}`
}

export function toErrorMessage(error: HookBoundaryValue): string {
  return error instanceof Error ? error.message : String(error)
}

export function cloneMessageRecord(
  message: RunnerMessageRecord,
): RunnerMessageRecord {
  const clone = {
    role: message.role,
    text: message.text,
  }
  const cloneWithContent = message.content
    ? { ...clone, content: message.content.map((content) => ({ ...content })) }
    : clone
  return message.metadata
    ? { ...cloneWithContent, metadata: { ...message.metadata } }
    : cloneWithContent
}

export function toMessageRecord(
  value: HookBoundaryValue,
): RunnerMessageRecord | undefined {
  return decodeOptional(decodeMessageRecordOption(value))
}

export function toFinalizeOutputPatch(
  value: HookBoundaryValue,
): Partial<RunnerRunFinalizeBeforeHookEvent["output"]> | undefined {
  return decodeOptional(decodeRunOutputPatchOption(value))
}

export function toFinalizeHookResult(
  value: HookBoundaryValue,
): RunnerRunFinalizeBeforeHookResult | undefined {
  return decodeOptional(decodeRunFinalizeBeforeHookResult(value))
}

export function normalizePriority(value: HookBoundaryValue): number {
  if (value === undefined) return 0
  if (!Predicate.isNumber(value) || !Number.isFinite(value)) {
    const received = JSON.stringify(value) ?? "<unserializable>"
    throw new Error(
      `Hook priority must be a finite number, received ${received}`,
    )
  }
  return value
}

export function hasPromptSubmitPatch(
  result: RunnerPromptSubmitBeforeHookResult,
): boolean {
  return result.prompt !== undefined
}
