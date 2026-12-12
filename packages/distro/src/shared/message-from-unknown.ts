import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

const ErrorMessageSchema = Schema.Struct({ message: Schema.String })

export function messageFromUnknown(error: unknown): string {
  const decodedMessage = Schema.decodeUnknownOption(ErrorMessageSchema)(error)
  if (error instanceof Error && error.message.trim()) return error.message
  if (Predicate.isString(error)) return error
  if (
    Predicate.isNumber(error) ||
    Predicate.isBoolean(error) ||
    Predicate.isBigInt(error)
  ) {
    return String(error)
  }
  if (Predicate.isObject(error)) {
    if (Option.isSome(decodedMessage) && decodedMessage.value.message.trim()) {
      return decodedMessage.value.message.trim()
    }
    try {
      if (Predicate.isString(error.error) && error.error.trim()) {
        return error.error.trim()
      }
    } catch {}
    const seen = new WeakSet<object>()
    try {
      const json = JSON.stringify(error, (_key, nested) => {
        if (Predicate.isBigInt(nested)) return nested.toString()
        if (Predicate.isFunction(nested)) {
          return `[Function ${nested.name || "anonymous"}]`
        }
        if (Predicate.isObject(nested)) {
          if (seen.has(nested)) return "[Circular]"
          seen.add(nested)
        }
        return nested
      })
      if (json && json !== "{}") return json
    } catch {}
  }
  try {
    const fallback = String(error)
    return fallback === "[object Object]" ? "Unknown object error" : fallback
  } catch {
    return "Unknown object error"
  }
}
