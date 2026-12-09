import { Schema } from "effect"

export const DiagnosticLocalIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^dh_[A-Za-z0-9_-]+$/u),
)
export type DiagnosticLocalId = Schema.Schema.Type<
  typeof DiagnosticLocalIdSchema
>

export const ApplicationRuntimeDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("application-runtime"),
  localId: DiagnosticLocalIdSchema,
})
export type ApplicationRuntimeDiagnosticHandle = Schema.Schema.Type<
  typeof ApplicationRuntimeDiagnosticHandleSchema
>

export const PartitionDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("partition"),
  localId: DiagnosticLocalIdSchema,
})
export type PartitionDiagnosticHandle = Schema.Schema.Type<
  typeof PartitionDiagnosticHandleSchema
>

export const SurfaceScopeDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("surface-scope"),
  localId: DiagnosticLocalIdSchema,
})
export type SurfaceScopeDiagnosticHandle = Schema.Schema.Type<
  typeof SurfaceScopeDiagnosticHandleSchema
>

export const RouteOccurrenceDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("route-occurrence"),
  localId: DiagnosticLocalIdSchema,
})
export type RouteOccurrenceDiagnosticHandle = Schema.Schema.Type<
  typeof RouteOccurrenceDiagnosticHandleSchema
>

export const ProjectionInstanceDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("projection-instance"),
  localId: DiagnosticLocalIdSchema,
})
export type ProjectionInstanceDiagnosticHandle = Schema.Schema.Type<
  typeof ProjectionInstanceDiagnosticHandleSchema
>
