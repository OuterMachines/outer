import { Result, Schema } from "effect"

import type {
  ProcessorToolDefinition,
  ProcessorToolInputSchema,
  ProcessorToolInvocationContext,
  ProcessorToolOutputSchema,
  ProcessorToolParseResult,
  ProcessorPlainValue,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
  ProcessorUnknownRecord,
} from "./types.js"

type ToolSchemaType<TSchema extends Schema.Decoder<unknown>> = TSchema["Type"]

function formatSchemaIssue(issue: Schema.SchemaError): string[] {
  const message = issue.toString().trim()
  return [message || "Invalid tool input"]
}

function toJsonSchema(schema: Schema.Top): ProcessorUnknownRecord {
  const document = Schema.toJsonSchemaDocument(schema)
  return Object.assign(
    { ...document.schema },
    Object.keys(document.definitions).length > 0
      ? { $defs: document.definitions }
      : {},
  )
}

function createInputSchema<TSchema extends Schema.Decoder<unknown>>(
  schema: TSchema,
): ProcessorToolInputSchema<ToolSchemaType<TSchema>> {
  return createToolSchema(schema)
}

function createOutputSchema<Result>(
  schema: Schema.Decoder<Result>,
): ProcessorToolOutputSchema<Result> {
  return createToolSchema(schema)
}

function createToolSchema<TSchema extends Schema.Decoder<unknown>>(
  schema: TSchema,
): ProcessorToolInputSchema<ToolSchemaType<TSchema>> {
  const decode = Schema.decodeUnknownResult(schema)

  return {
    jsonSchema: toJsonSchema(schema),
    parse(
      input: ProcessorPlainValue,
    ): ProcessorToolParseResult<ToolSchemaType<TSchema>> {
      const result = decode(input)
      if (Result.isSuccess(result)) {
        return {
          success: true,
          data: result.success,
        }
      }

      return {
        success: false,
        issues: formatSchemaIssue(result.failure),
      }
    },
  }
}

export function tool<
  TSchema extends Schema.Decoder<unknown>,
  Result = ProcessorPlainValue,
>(input: {
  name: string
  displayName?: string
  description: string
  toolUi?: ProcessorToolDefinition<
    ToolSchemaType<TSchema>,
    Result,
    TSchema
  >["toolUi"]
  schema: TSchema
  outputSchema?: Schema.Decoder<Result>
  effects?: ProcessorToolDefinition<
    ToolSchemaType<TSchema>,
    Result,
    TSchema
  >["effects"]
  internal?: true
  web?: true
  consequence?: ProcessorToolDefinition<
    ToolSchemaType<TSchema>,
    Result,
    TSchema
  >["consequence"]
  accessHints?: ProcessorToolDefinition<
    ToolSchemaType<TSchema>,
    Result,
    TSchema
  >["accessHints"]
  preflight?: (
    args: ToolSchemaType<TSchema>,
    context: ProcessorToolPreflightContext,
  ) =>
    | ProcessorToolPreflightResult<ToolSchemaType<TSchema>>
    | Promise<ProcessorToolPreflightResult<ToolSchemaType<TSchema>>>
  execute: (
    args: ToolSchemaType<TSchema>,
    context: ProcessorToolInvocationContext,
  ) => Promise<Result>
}): ProcessorToolDefinition<ToolSchemaType<TSchema>, Result, TSchema> {
  const outputSchema = input.outputSchema
    ? createOutputSchema(input.outputSchema)
    : undefined

  const displayName = input.displayName?.trim()
  return Object.assign(
    {
      kind: "outer_processor_tool" as const,
      name: input.name,
      description: input.description,
      schema: input.schema,
      inputSchema: createInputSchema(input.schema),
      effects: input.effects,
      consequence: input.consequence,
      accessHints: input.accessHints,
      preflight: input.preflight,
      execute: input.execute,
    },
    displayName ? { displayName } : {},
    input.internal ? { internal: input.internal } : {},
    input.web ? { web: input.web } : {},
    input.toolUi ? { toolUi: input.toolUi } : {},
    outputSchema ? { outputSchema } : {},
  )
}
