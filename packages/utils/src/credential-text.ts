const CREDENTIAL_TEXT_ALTERNATION = String.raw`sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}`

const PROJECT_KEY_BODY = String.raw`(?=[A-Za-z0-9_-]{0,39}[0-9])(?=[A-Za-z0-9_-]{0,39}[A-Z])[A-Za-z0-9_-]{40}`

const PLAIN_KEY_BODY = String.raw`(?=[A-Za-z0-9]{0,47}[0-9])(?=[A-Za-z0-9]{0,47}[A-Z])(?=[A-Za-z0-9]{0,47}[a-z])[A-Za-z0-9]{48}`

const ISSUED_KEY = String.raw`sk-ant-[a-z]{2,6}[0-9]{2}-[A-Za-z0-9_-]{16}|sk-(?:proj|svcacct|admin)-${PROJECT_KEY_BODY}|sk-${PLAIN_KEY_BODY}|gh[pousr]_[A-Za-z0-9]{36}|xox[baprs]-[0-9]{6,15}-[0-9A-Za-z]`

const GLUED_TO_A_WORD = String.raw`(?<=[A-Za-z0-9_])(?=${ISSUED_KEY})`

const AFTER_AN_ESCAPE = String.raw`(?<=\\[nrtbf"/\\]|\\u[0-9A-Fa-f]{4})`

export const CREDENTIAL_TEXT_SPAN = String.raw`(?:\b|${GLUED_TO_A_WORD})(?:${CREDENTIAL_TEXT_ALTERNATION})\b`

const modelBoundCredentialSpanPattern = new RegExp(
  String.raw`(?:${AFTER_AN_ESCAPE}|\b|${GLUED_TO_A_WORD})(?:${CREDENTIAL_TEXT_ALTERNATION})\b`,
  "g",
)

export function redactCredentialTextForModel(value: string) {
  return value.replace(modelBoundCredentialSpanPattern, "[redacted]")
}

export function redactCredentialTextForModelKeepingLength(value: string) {
  return value.replace(modelBoundCredentialSpanPattern, (span) =>
    "[redacted]".padEnd(span.length, "*"),
  )
}
