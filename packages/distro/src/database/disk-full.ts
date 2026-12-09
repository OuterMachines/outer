import type { GatewayUnknownValue } from "@outer/gate"
import { availableVolumeBytes } from "@outer/services/object-store"
import { Effect, Predicate } from "effect"

const FULL_DISK_CODES = new Set([
  "ENOSPC",
  "SQLITE_FULL",
  "storage_insufficient",
  "object_store_storage_insufficient",
])
const FULL_DISK_TEXT = /no space left on device|database or disk is full/iu
const NEARLY_FULL_BYTES = 64 * 1024 * 1024
const OUT_OF_FILES_CODES = new Set(["ENFILE", "EMFILE"])
const OUT_OF_FILES_TEXT = /too many open files/iu
const CAUSE_KEYS = [
  "cause",
  "reason",
  "details",
  "error",
  "failure",
  "reasons",
  "defect",
] as const

export const DISK_FULL_DETAIL = { code: "ENOSPC" }

export const DISK_FULL_AT_START =
  "The Gateway did not start: the disk that holds its data is full. Free some space on it, then start Outer again."

export const DISK_FULL_REFUSAL =
  "The disk that holds Outer's data is full, so this was not saved. Free some space on it, then try again."

export const DISK_FULL_UNRECORDED_END =
  "It is held because the disk that holds Outer's data is full, so its progress cannot be recorded. Free some space on it; Outer goes on by itself as soon as it can write again."

export const DISK_FULL_MERGE_WAITING =
  "The disk that holds Outer's data is full. Free some space on it; Outer merges these changes as soon as it can write again."

export const DISK_FULL_REASON =
  "the disk that holds Outer's data is full. Free some space on it, then try again."

function anyCause(
  value: GatewayUnknownValue,
  codeMatches: (code: string) => boolean,
  text: RegExp | null,
  seen = new WeakSet<object>(),
): boolean {
  if (Predicate.isString(value)) return text !== null && text.test(value)
  if (Array.isArray(value))
    return value.some((item) => anyCause(item, codeMatches, text, seen))
  if (!Predicate.isObject(value) || seen.has(value)) return false
  seen.add(value)
  if (
    Predicate.hasProperty(value, "code") &&
    Predicate.isString(value.code) &&
    codeMatches(value.code)
  )
    return true
  if (value instanceof Error && text !== null && text.test(value.message))
    return true
  return CAUSE_KEYS.some(
    (key) =>
      Predicate.hasProperty(value, key) &&
      anyCause(value[key], codeMatches, text, seen),
  )
}

export function diskIsFull(value: GatewayUnknownValue) {
  return anyCause(value, (code) => FULL_DISK_CODES.has(code), FULL_DISK_TEXT)
}

export function computerIsOutOfFiles(value: GatewayUnknownValue) {
  return anyCause(
    value,
    (code) => OUT_OF_FILES_CODES.has(code),
    OUT_OF_FILES_TEXT,
  )
}

export function volumeIsNearlyFull(path: string) {
  return availableVolumeBytes(path).pipe(
    Effect.map((available) => available < NEARLY_FULL_BYTES),
    Effect.orElseSucceed(() => false),
  )
}

export function storeCouldNotUseItsFiles(value: GatewayUnknownValue) {
  return anyCause(
    value,
    (code) => code.startsWith("SQLITE_IOERR") || code === "SQLITE_CANTOPEN",
    null,
  )
}

export const DISK_FULL_STATUS =
  "The disk that holds Outer's data is full. Free some space on it."
