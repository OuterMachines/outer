export type OfficePreviewErrorCode =
  | "office-invalid"
  | "office-not-open-xml"
  | "office-too-many-entries"
  | "office-too-large-expanded"
  | "office-xml-declarations"
  | "office-timeout"
  | "office-engine-stopped"
  | "office-engine-unreadable"
  | "encryption-unsupported"
  | "password-required"
  | "password-incorrect"
  | "presentation-no-worker-fonts"
  | "workbook-sheet-count"
  | "parse-failed"

export class OfficePreviewError extends Error {
  readonly code: OfficePreviewErrorCode

  constructor(code: OfficePreviewErrorCode, message?: string) {
    super(message ?? officeErrorMessage(code))
    this.name = "OfficePreviewError"
    this.code = code
  }
}

export function isOfficePreviewError(
  error: Error | string | number | boolean | null | undefined,
): error is OfficePreviewError {
  return error instanceof OfficePreviewError
}

const OFFICE_ERROR_MESSAGES = {
  "office-invalid": "This Office file appears damaged or unsupported.",
  "office-not-open-xml":
    "Only modern Office formats (.docx, .xlsx, .pptx) can be previewed.",
  "office-too-many-entries":
    "This Office archive contains too many entries to preview safely.",
  "office-too-large-expanded":
    "This Office file expands beyond the safe preview size limit.",
  "office-xml-declarations":
    "This Office file contains unsupported XML declarations.",
  "office-timeout": "This document took too long to preview.",
  "office-engine-stopped": "The Office viewer stopped unexpectedly.",
  "office-engine-unreadable": "Could not read the Office viewer response.",
  "encryption-unsupported":
    "This file uses an encryption method that cannot be previewed.",
  "password-required": "This file requires a password.",
  "password-incorrect": "Incorrect password. Try again.",
  "presentation-no-worker-fonts":
    "This browser cannot load fonts inside a background worker.",
  "workbook-sheet-count": "This workbook has too many sheets to preview.",
  "parse-failed": "Could not render this Office document.",
} as const satisfies Record<OfficePreviewErrorCode, string>

export function officeErrorMessage(code: OfficePreviewErrorCode): string {
  return OFFICE_ERROR_MESSAGES[code]
}

export function formatOfficeCause(cause: Error | string): string {
  if (cause instanceof OfficePreviewError) return officeErrorMessage(cause.code)
  if (cause instanceof Error && cause.message.length > 0) return cause.message
  if (cause instanceof Error) return "Could not render this Office document."
  return cause.length > 0 ? cause : "Could not render this Office document."
}
