import type { OfficePreviewErrorCode } from "#internal/office-preview/office-errors"

export type OfficeDocumentKind = "docx" | "xlsx" | "pptx"

export const OFFICE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024
export const OFFICE_PREVIEW_MAX_EXPANDED_BYTES = 64 * 1024 * 1024
export const OFFICE_PREVIEW_MAX_SPREADSHEET_EXPANDED_BYTES = 128 * 1024 * 1024
export const OFFICE_PREVIEW_MAX_ENTRIES = 2048

/** Workbook settings extracted during preflight for the spreadsheet worker. */
export type WorkbookView = {
  /** The default cell style's widest digit, in CSS pixels. */
  readonly digitWidth: number
  /** The theme's heading and body fonts, which chart text names as `+mj-lt` and `+mn-lt`. */
  readonly themeFonts: { readonly major: string; readonly minor: string }
}

export type OfficePrepareRequest =
  | {
      readonly type: "open"
      readonly kind: OfficeDocumentKind
      readonly bytes: ArrayBuffer
    }
  | {
      readonly type: "unlock"
      readonly password: string
    }

export type OfficePrepareResult =
  | {
      readonly type: "password"
      readonly incorrect: boolean
    }
  | {
      readonly type: "error"
      readonly code: OfficePreviewErrorCode
      readonly message: string
    }
  | {
      readonly type: "ready"
      readonly kind: OfficeDocumentKind
      readonly bytes: ArrayBuffer
      readonly view: WorkbookView | undefined
    }
