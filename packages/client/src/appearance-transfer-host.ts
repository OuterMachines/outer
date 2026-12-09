import type { ThemeProfile } from "@outer/design-contract"
import { ThemeProfileSchema } from "@outer/design-contract"
import { Context, Effect, Schema } from "effect"

export const OuterClientAppearanceTransferFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("appearance-transfer-failure"),
  operation: Schema.Literals(["import", "export"]),
  reason: Schema.Literals([
    "unavailable",
    "permission-denied",
    "input-too-large",
    "invalid-profile",
    "io-failed",
  ]),
  redacted: Schema.Literal(true),
})
export type OuterClientAppearanceTransferFailure = Schema.Schema.Type<
  typeof OuterClientAppearanceTransferFailureSchema
>

export const OuterClientAppearanceImportResultSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("cancelled"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("selected"),
    profile: ThemeProfileSchema,
  }),
])
export type OuterClientAppearanceImportResult = Schema.Schema.Type<
  typeof OuterClientAppearanceImportResultSchema
>

export const OuterClientAppearanceExportInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  profile: ThemeProfileSchema,
})
export type OuterClientAppearanceExportInput = Schema.Schema.Type<
  typeof OuterClientAppearanceExportInputSchema
>

export const OuterClientAppearanceExportResultSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("cancelled"),
  }),
  Schema.Struct({ version: Schema.Literal(1), _tag: Schema.Literal("saved") }),
])
export type OuterClientAppearanceExportResult = Schema.Schema.Type<
  typeof OuterClientAppearanceExportResultSchema
>

export interface OuterClientAppearanceTransferHostService {
  readonly importThemeProfile: Effect.Effect<
    OuterClientAppearanceImportResult,
    OuterClientAppearanceTransferFailure
  >
  readonly exportThemeProfile: (
    input: Readonly<{ version: 1; profile: ThemeProfile }>,
  ) => Effect.Effect<
    OuterClientAppearanceExportResult,
    OuterClientAppearanceTransferFailure
  >
}

export class OuterClientAppearanceTransferHost extends Context.Service<
  OuterClientAppearanceTransferHost,
  OuterClientAppearanceTransferHostService
>()(
  "@outer/client/appearance-transfer-host/OuterClientAppearanceTransferHost",
) {}
