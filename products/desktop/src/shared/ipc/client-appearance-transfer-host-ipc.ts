import {
  OuterClientAppearanceExportInputSchema,
  OuterClientAppearanceExportResultSchema,
  OuterClientAppearanceImportResultSchema,
  OuterClientAppearanceTransferFailureSchema,
} from "@outer/client/appearance-transfer-host"
import { Schema } from "effect"

const FailureResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("failure"),
  failure: OuterClientAppearanceTransferFailureSchema,
})

export const DesktopClientAppearanceImportResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: OuterClientAppearanceImportResultSchema,
  }),
  FailureResponseSchema,
])

export const DesktopClientAppearanceExportInputSchema =
  OuterClientAppearanceExportInputSchema

export const DesktopClientAppearanceExportResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: OuterClientAppearanceExportResultSchema,
  }),
  FailureResponseSchema,
])

export const ClientAppearanceTransferHostIpc = Object.freeze({
  importThemeProfile: "outer:client-appearance-transfer:import-theme-profile",
  exportThemeProfile: "outer:client-appearance-transfer:export-theme-profile",
})
