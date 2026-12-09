import { Schema } from "effect"

export const MAX_PORTABLE_THEME_PROFILE_JSON_BYTES = 16_384

export const PortableThemeProfileJsonErrorReasonSchema = Schema.Literals([
  "input-too-large",
  "byte-order-mark",
  "invalid-utf8",
  "malformed-json",
  "trailing-data",
  "duplicate-key",
  "invalid-unicode",
  "unsafe-number",
  "canonicalization-failed",
])
export type PortableThemeProfileJsonErrorReason = Schema.Schema.Type<
  typeof PortableThemeProfileJsonErrorReasonSchema
>

export class PortableThemeProfileJsonError extends Schema.TaggedError<PortableThemeProfileJsonError>()(
  "PortableThemeProfileJsonError",
  { reason: PortableThemeProfileJsonErrorReasonSchema },
) {}
