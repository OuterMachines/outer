import {
  Array as Arr,
  JsonSchema,
  Record as Rec,
  type Schema,
  SchemaRepresentation,
} from "effect"

type OpenApiComponents = Record<string, JsonSchema.JsonSchema>

const hasJsonValue = (representation: SchemaRepresentation.Representation) =>
  representation._tag !== "Undefined" && representation._tag !== "Void"

function withoutAbsentValues(
  representation: SchemaRepresentation.Representation,
): SchemaRepresentation.Representation {
  switch (representation._tag) {
    case "Union": {
      const types = representation.types
        .filter(hasJsonValue)
        .map(withoutAbsentValues)
      const [only, ...others] = types
      if (!only) return representation
      if (others.length > 0 || representation.checks.length > 0)
        return { ...representation, types }
      if (representation.annotations === undefined) return only
      return only._tag === "Reference"
        ? { ...representation, types }
        : {
            ...only,
            annotations: { ...only.annotations, ...representation.annotations },
          }
    }
    case "Objects":
      return {
        ...representation,
        propertySignatures: representation.propertySignatures.map(
          (property) => ({
            ...property,
            type: withoutAbsentValues(property.type),
          }),
        ),
        indexSignatures: representation.indexSignatures.map((signature) => ({
          ...signature,
          type: withoutAbsentValues(signature.type),
        })),
      }
    case "Arrays":
      return {
        ...representation,
        elements: representation.elements.map((element) => ({
          ...element,
          type: withoutAbsentValues(element.type),
        })),
        rest: representation.rest.map(withoutAbsentValues),
      }
    case "Suspend":
      return {
        ...representation,
        thunk: withoutAbsentValues(representation.thunk),
      }
    case "Declaration":
      return {
        ...representation,
        typeParameters: representation.typeParameters.map(withoutAbsentValues),
      }
    default:
      return representation
  }
}

const jsonRepresentations = (
  document: SchemaRepresentation.MultiDocument,
): SchemaRepresentation.MultiDocument => ({
  representations: Arr.map(document.representations, withoutAbsentValues),
  references: Rec.map(document.references, withoutAbsentValues),
})

/**
 * Convert related Effect schemas together so stable identifiers become shared
 * OpenAPI components and every emitted reference retains its definition.
 */
export function openApiComponentSchemas<
  const Schemas extends Readonly<Record<string, Schema.Top>>,
>(
  schemas: Schemas,
  options?: Schema.ToJsonSchemaOptions,
): OpenApiComponents & {
  readonly [Name in keyof Schemas]: JsonSchema.JsonSchema
}
export function openApiComponentSchemas(
  schemas: Readonly<Record<string, Schema.Top>>,
  options?: Schema.ToJsonSchemaOptions,
) {
  const entries = Object.entries(schemas)
  const first = entries[0]
  if (!first) return {}
  const document = JsonSchema.toMultiDocumentOpenApi3_1(
    SchemaRepresentation.toJsonSchemaMultiDocument(
      jsonRepresentations(
        SchemaRepresentation.toRepresentations([
          first[1].ast,
          ...entries.slice(1).map(([, schema]) => schema.ast),
        ]),
      ),
      options,
    ),
  )
  return {
    ...Object.fromEntries(
      entries.map(([name], index) => {
        const schema = document.schemas[index]
        if (!schema) throw new Error(`Missing OpenAPI schema for ${name}`)
        return [name, schema]
      }),
    ),
    ...document.definitions,
  }
}
