import {
  ThemeProfileIdSchema,
  ThemeProfileNameSchema,
  UserThemeProfileIdSchema,
} from "@outer/design-contract"
import { Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const CopyProfileRequestedSchema = Schema.Struct({
  _tag: Schema.Literal("copy-profile-requested"),
  sourceProfileId: ThemeProfileIdSchema,
  newProfileId: UserThemeProfileIdSchema,
  name: ThemeProfileNameSchema,
})

const ImportProfileRequestedSchema = Schema.Struct({
  _tag: Schema.Literal("import-profile-requested"),
  newProfileId: UserThemeProfileIdSchema,
})

const ExportProfileRequestedSchema = Schema.Struct({
  _tag: Schema.Literal("export-profile-requested"),
  profileId: ThemeProfileIdSchema,
})

export const ThemeProfileTransferIntentSchema = Schema.Union([
  CopyProfileRequestedSchema,
  ImportProfileRequestedSchema,
  ExportProfileRequestedSchema,
])
export type ThemeProfileTransferIntent = Schema.Schema.Type<
  typeof ThemeProfileTransferIntentSchema
>

export const decodeThemeProfileTransferIntent = Schema.decodeUnknownSync(
  ThemeProfileTransferIntentSchema,
  strictDecodeOptions,
)
