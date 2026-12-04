import { Cause, Predicate } from "effect"
import { redactText } from "#environment-driver/observations"

const FAILURE_CHARACTERS = 2_000
const CAUSES_NAMED = 4
const PRIVATE_VALUE =
  /((?:token|secret|password|passphrase|authorization|cookie|credential|api[-_ ]?key)[a-z]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:bearer\s+)?[^\s,}\])]+)/giu
const BEARER_VALUE = /(bearer\s+)[^\s"',}\])]+/giu

function nameOf(error: unknown) {
  return Predicate.hasProperty(error, "_tag")
    ? String(error._tag)
    : error instanceof Error
      ? error.name
      : "a value that is not an error"
}

function messageOf(error: unknown) {
  return Predicate.hasProperty(error, "message")
    ? String(error.message)
    : String(error)
}

export function withoutSecrets(text: string, secrets: ReadonlyArray<string>) {
  return redactText(text, secrets)
    .replace(BEARER_VALUE, "$1[redacted]")
    .replace(PRIVATE_VALUE, "$1[redacted]")
}

export function failureText<E>(
  failed: Cause.Cause<E>,
  secrets: ReadonlyArray<string> = [],
) {
  const error = Cause.squash(failed)
  const told = [messageOf(error)]
  let cause = error instanceof Error ? error.cause : undefined
  while (cause instanceof Error && told.length <= CAUSES_NAMED) {
    const message = cause.message
    if (!told.some((before) => before.includes(message))) told.push(message)
    cause = cause.cause
  }
  return withoutSecrets(
    `${nameOf(error)}: ${told.join(" Caused by: ")}`,
    secrets,
  ).slice(0, FAILURE_CHARACTERS)
}
