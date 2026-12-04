import { SurfaceDefinitionIdSchema } from "@outer/constellation"
import { AppSidebarItemSchema } from "@outer/ui-react"
import { Schema } from "effect"

export const OuterClientRootSurfaceId = Schema.decodeUnknownSync(
  SurfaceDefinitionIdSchema,
)("outer.client-root")

export const OuterClientSpaceCatalogSchema = Schema.Array(AppSidebarItemSchema)

export type OuterClientSpaceCatalog = typeof OuterClientSpaceCatalogSchema.Type

export const OuterClientRootSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  items: OuterClientSpaceCatalogSchema,
})

export type OuterClientRootSurfaceInput =
  typeof OuterClientRootSurfaceInputSchema.Type
