import type {
  ProcessorToolDefinition,
  ProcessorToolDescriptor,
  ProcessorToolInputSchema,
  ProcessorToolInvocationContext,
  ProcessorToolOutputSchema,
  ProcessorToolParseResult,
} from "@outer/processor"
import type { ExecutionSurfaceToolInventoryEntry } from "@outer/services/execution-surface/runtime"
import { Data, Effect, Option, Predicate, Schema } from "effect"

const OpenApiRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeOpenApiRecordOption =
  Schema.decodeUnknownOption(OpenApiRecordSchema)
const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const
const READ_ONLY_METHODS = new Set(["get", "head", "options"])

type OpenApiValue = Schema.Schema.Type<typeof Schema.Unknown>
type OpenApiRecord = Record<string, OpenApiValue>
type HttpMethod = (typeof HTTP_METHODS)[number]

function optionalProperties<TProperties extends object>(
  include: boolean,
  properties: TProperties,
): Partial<TProperties> {
  return include ? properties : {}
}

const UPPERCASE_HTTP_METHODS = {
  get: "GET",
  put: "PUT",
  post: "POST",
  delete: "DELETE",
  options: "OPTIONS",
  head: "HEAD",
  patch: "PATCH",
  trace: "TRACE",
} as const satisfies { readonly [Method in HttpMethod]: Uppercase<Method> }

function uppercaseHttpMethod(method: HttpMethod): Uppercase<HttpMethod> {
  return UPPERCASE_HTTP_METHODS[method]
}

export type OpenApiToolProgramParameterLocation =
  | "path"
  | "query"
  | "header"
  | "cookie"

export type OpenApiToolProgramOperation = {
  operationId: string
  method: Uppercase<HttpMethod>
  pathTemplate: string
  summary?: string
  description?: string
  baseUrl?: string
  security: OpenApiRecord[]
  securitySchemes: OpenApiRecord
}

export type OpenApiToolProgramInvocation = {
  operation: OpenApiToolProgramOperation
  pathParameters: OpenApiRecord
  queryParameters: OpenApiRecord
  headerParameters: OpenApiRecord
  cookieParameters: OpenApiRecord
  body?: OpenApiValue
}

export type OpenApiToolProgramSkippedOperation = {
  method: Uppercase<HttpMethod>
  pathTemplate: string
  operationId?: string
  reason: string
}

export type OpenApiToolProgramAdapterResult = {
  rawToolInventory: ExecutionSurfaceToolInventoryEntry[]
  skippedOperations: OpenApiToolProgramSkippedOperation[]
}

export type OpenApiToolProgramAdapterOptions = {
  document: OpenApiValue
  namespace: string
  pluginId?: string
  baseUrl?: string
  invoke(
    invocation: OpenApiToolProgramInvocation,
    context: ProcessorToolInvocationContext,
  ): Promise<OpenApiValue>
}

export class OpenApiToolProgramAdapterError extends Data.TaggedError(
  "OpenApiToolProgramAdapterError",
)<{
  message: string
  details?: OpenApiRecord
}> {}

type OpenApiParameter = {
  name: string
  location: OpenApiToolProgramParameterLocation
  required: boolean
  description?: string
  schema: OpenApiRecord
}

type OpenApiArgumentBinding =
  | {
      kind: "parameter"
      argumentName: string
      parameter: OpenApiParameter
    }
  | {
      kind: "body"
      argumentName: string
      required: boolean
    }

type OpenApiOperationInput =
  | {
      readonly skippedReason: string
    }
  | {
      readonly jsonSchema: OpenApiRecord
      readonly bindings: OpenApiArgumentBinding[]
    }

function asRecord(value: OpenApiValue): OpenApiRecord | undefined {
  const decoded = decodeOpenApiRecordOption(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function nonEmptyString(value: OpenApiValue): string | undefined {
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}

function sanitizeIdentifier(value: string, fallback: string): string {
  const normalized = value.replace(/[^a-zA-Z0-9_]/g, "_") || fallback
  return /^[0-9]/.test(normalized) ? `_${normalized}` : normalized
}

function decodeJsonPointerSegment(value: string): string {
  return value.replace(/~1/g, "/").replace(/~0/g, "~")
}

function resolveJsonPointer(
  document: OpenApiRecord,
  reference: string,
): OpenApiValue {
  if (!reference.startsWith("#/")) return undefined
  let current: OpenApiValue = document
  for (const rawSegment of reference.slice(2).split("/")) {
    const record = asRecord(current)
    if (!record) return undefined
    current = record[decodeJsonPointerSegment(rawSegment)]
  }
  return current
}

function resolveOpenApiValue(
  value: OpenApiValue,
  document: OpenApiRecord,
  references = new Set<string>(),
): OpenApiValue {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      resolveOpenApiValue(entry, document, new Set(references)),
    )
  }
  const record = asRecord(value)
  if (!record) return value

  const reference = nonEmptyString(record.$ref)
  if (reference) {
    if (!reference.startsWith("#/")) {
      throw new OpenApiToolProgramAdapterError({
        message: `External OpenAPI reference is not supported: ${reference}`,
      })
    }
    if (references.has(reference)) {
      return {
        description: `Recursive OpenAPI schema reference: ${reference}`,
      }
    }
    const target = resolveJsonPointer(document, reference)
    if (target === undefined) {
      throw new OpenApiToolProgramAdapterError({
        message: `OpenAPI reference was not found: ${reference}`,
      })
    }
    const nextReferences = new Set(references)
    nextReferences.add(reference)
    const resolved = asRecord(
      resolveOpenApiValue(target, document, nextReferences),
    )
    const siblings = Object.fromEntries(
      Object.entries(record)
        .filter(([key]) => key !== "$ref")
        .map(([key, entry]) => [
          key,
          resolveOpenApiValue(entry, document, new Set(references)),
        ]),
    )
    return {
      ...resolved,
      ...siblings,
    }
  }

  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      resolveOpenApiValue(entry, document, new Set(references)),
    ]),
  )
}

function schemaTypeMatches(value: OpenApiValue, type: string): boolean {
  if (type === "null") return value === null
  if (type === "array") return Array.isArray(value)
  if (type === "object") {
    return Predicate.isObject(value) && !Array.isArray(value)
  }
  if (type === "string") return Predicate.isString(value)
  if (type === "boolean") return Predicate.isBoolean(value)
  if (type === "integer") return Number.isInteger(value)
  if (type === "number") {
    return Predicate.isNumber(value) && Number.isFinite(value)
  }
  return true
}

function validateJsonSchema(
  value: OpenApiValue,
  schema: OpenApiRecord,
  path: string,
): string[] {
  if (value === null && schema.nullable === true) return []
  if (Object.hasOwn(schema, "const") && value !== schema.const) {
    return [`${path} must equal ${JSON.stringify(schema.const)}.`]
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((candidate) => Object.is(candidate, value))
  ) {
    return [`${path} must be one of ${schema.enum.map(String).join(", ")}.`]
  }
  const union = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined
  if (union) {
    const valid = union.some((candidate) => {
      const candidateSchema = asRecord(candidate)
      return (
        candidateSchema &&
        validateJsonSchema(value, candidateSchema, path).length === 0
      )
    })
    return valid ? [] : [`${path} does not match an allowed schema.`]
  }
  if (Array.isArray(schema.allOf)) {
    return schema.allOf.flatMap((candidate) => {
      const candidateSchema = asRecord(candidate)
      return candidateSchema
        ? validateJsonSchema(value, candidateSchema, path)
        : []
    })
  }

  const declaredTypes = Array.isArray(schema.type)
    ? schema.type.filter(Predicate.isString)
    : Predicate.isString(schema.type)
      ? [schema.type]
      : []
  if (
    declaredTypes.length > 0 &&
    !declaredTypes.some((type) => schemaTypeMatches(value, type))
  ) {
    return [`${path} must be ${declaredTypes.join(" or ")}.`]
  }

  if (Array.isArray(value)) {
    const itemSchema = asRecord(schema.items)
    return itemSchema
      ? value.flatMap((entry, index) =>
          validateJsonSchema(entry, itemSchema, `${path}[${index}]`),
        )
      : []
  }

  const record = asRecord(value)
  if (!record) return []
  const properties = asRecord(schema.properties) ?? {}
  const required = Array.isArray(schema.required)
    ? schema.required.filter(Predicate.isString)
    : []
  const issues = required.flatMap((key) =>
    Object.hasOwn(record, key) ? [] : [`${path}.${key} is required.`],
  )
  if (schema.additionalProperties === false) {
    issues.push(
      ...Object.keys(record).flatMap((key) =>
        Object.hasOwn(properties, key)
          ? []
          : [`${path}.${key} is not allowed.`],
      ),
    )
  }
  for (const [key, propertySchemaValue] of Object.entries(properties)) {
    if (!Object.hasOwn(record, key)) continue
    const propertySchema = asRecord(propertySchemaValue)
    if (!propertySchema) continue
    issues.push(
      ...validateJsonSchema(record[key], propertySchema, `${path}.${key}`),
    )
  }
  return issues
}

function makeJsonSchemaParser<T>(
  jsonSchema: OpenApiRecord,
  admits: (input: OpenApiValue) => input is T,
): ProcessorToolInputSchema<T> {
  return {
    jsonSchema,
    parse(input: OpenApiValue): ProcessorToolParseResult<T> {
      const issues = validateJsonSchema(input, jsonSchema, "input")
      if (issues.length > 0) return { success: false, issues }
      return admits(input)
        ? { success: true, data: input }
        : { success: false, issues: ["input does not match its schema."] }
    },
  }
}

function makeJsonOutputSchema(
  jsonSchema: OpenApiRecord,
): ProcessorToolOutputSchema {
  return makeJsonSchemaParser(jsonSchema, Predicate.isUnknown)
}

function mergeParameters(
  pathParameters: OpenApiValue,
  operationParameters: OpenApiValue,
  document: OpenApiRecord,
): OpenApiParameter[] {
  const byKey = new Map<string, OpenApiParameter>()
  for (const rawParameter of [
    ...(Array.isArray(pathParameters) ? pathParameters : []),
    ...(Array.isArray(operationParameters) ? operationParameters : []),
  ]) {
    const parameter = asRecord(resolveOpenApiValue(rawParameter, document))
    const location = nonEmptyString(parameter?.in)
    const name = nonEmptyString(parameter?.name)
    if (
      !parameter ||
      !name ||
      (location !== "path" &&
        location !== "query" &&
        location !== "header" &&
        location !== "cookie")
    ) {
      continue
    }
    const schemaValue =
      asRecord(parameter.schema) ??
      asRecord(
        asRecord(asRecord(parameter.content)?.["application/json"])?.schema,
      )
    const schema = asRecord(
      resolveOpenApiValue(schemaValue ?? {}, document),
    ) ?? { description: "Opaque OpenAPI parameter." }
    byKey.set(`${location}:${name}`, {
      name,
      location,
      required: location === "path" || parameter.required === true,
      ...optionalProperties(Boolean(nonEmptyString(parameter.description)), {
        description: nonEmptyString(parameter.description),
      }),
      schema,
    })
  }
  return [...byKey.values()]
}

function uniqueArgumentName(preferred: string, usedNames: Set<string>): string {
  if (!usedNames.has(preferred)) {
    usedNames.add(preferred)
    return preferred
  }
  let index = 2
  while (usedNames.has(`${preferred}_${index}`)) {
    index += 1
  }
  const unique = `${preferred}_${index}`
  usedNames.add(unique)
  return unique
}

function buildOperationInput(input: {
  parameters: OpenApiParameter[]
  requestBody: OpenApiRecord | undefined
  document: OpenApiRecord
}): OpenApiOperationInput {
  const usedNames = new Set<string>()
  const properties: OpenApiRecord = {}
  const required: string[] = []
  const bindings: OpenApiArgumentBinding[] = []
  const baseNames = input.parameters.map((parameter) =>
    sanitizeIdentifier(parameter.name, "parameter"),
  )

  input.parameters.forEach((parameter, index) => {
    const baseName = baseNames[index] ?? "parameter"
    const duplicate =
      baseNames.filter((candidate) => candidate === baseName).length > 1
    const argumentName = uniqueArgumentName(
      duplicate ? `${parameter.location}_${baseName}` : baseName,
      usedNames,
    )
    properties[argumentName] = {
      ...parameter.schema,
      ...optionalProperties(Boolean(parameter.description), {
        description: parameter.description,
      }),
    }
    if (parameter.required) required.push(argumentName)
    bindings.push({
      kind: "parameter",
      argumentName,
      parameter,
    })
  })

  if (input.requestBody) {
    const content = asRecord(input.requestBody.content)
    const mediaType = jsonMediaType(content)
    const schemaValue = asRecord(asRecord(mediaType)?.schema)
    if (!schemaValue) {
      return {
        skippedReason: "Request body does not declare a supported JSON schema.",
      } as const
    }
    const argumentName = uniqueArgumentName(
      usedNames.has("body") ? "request_body" : "body",
      usedNames,
    )
    properties[argumentName] =
      asRecord(resolveOpenApiValue(schemaValue, input.document)) ?? {}
    const bodyRequired = input.requestBody.required === true
    if (bodyRequired) required.push(argumentName)
    bindings.push({
      kind: "body",
      argumentName,
      required: bodyRequired,
    })
  }

  return {
    jsonSchema: {
      type: "object",
      additionalProperties: false,
      properties,
      ...optionalProperties(required.length > 0, { required }),
    },
    bindings,
  } as const
}

function jsonMediaType(content: OpenApiRecord | undefined): OpenApiValue {
  if (!content) return undefined
  if (Object.hasOwn(content, "application/json")) {
    return content["application/json"]
  }
  const jsonEntry = Object.entries(content).find(([mediaType]) => {
    const normalized = mediaType.toLowerCase().split(";")[0]?.trim() ?? ""
    return normalized.endsWith("+json") || normalized === "*/*"
  })
  return jsonEntry?.[1]
}

function successfulJsonResponseSchema(
  responsesValue: OpenApiValue,
  document: OpenApiRecord,
): OpenApiRecord | undefined {
  const responses = asRecord(responsesValue)
  if (!responses) return undefined
  const successfulResponse = Object.entries(responses)
    .filter(([status]) => /^2\d\d$/.test(status))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, response]) => asRecord(resolveOpenApiValue(response, document)))
    .find(Boolean)
  if (!successfulResponse) return undefined
  const content = asRecord(successfulResponse.content)
  const mediaType = jsonMediaType(content)
  const schemaValue = asRecord(asRecord(mediaType)?.schema)
  return schemaValue
    ? asRecord(resolveOpenApiValue(schemaValue, document))
    : undefined
}

function serverUrl(value: OpenApiValue): string | undefined {
  const servers = Array.isArray(value) ? value : []
  for (const server of servers) {
    const url = nonEmptyString(asRecord(server)?.url)
    if (url) return url
  }
  return undefined
}

function operationBaseUrl(input: {
  configuredBaseUrl?: string
  operation: OpenApiRecord
  pathItem: OpenApiRecord
  document: OpenApiRecord
}): string | undefined {
  return (
    nonEmptyString(input.configuredBaseUrl) ??
    serverUrl(input.operation.servers) ??
    serverUrl(input.pathItem.servers) ??
    serverUrl(input.document.servers)
  )
}

function operationDescription(
  operation: OpenApiRecord,
  method: HttpMethod,
  pathTemplate: string,
): string {
  return (
    nonEmptyString(operation.description) ??
    nonEmptyString(operation.summary) ??
    `${method.toUpperCase()} ${pathTemplate}`
  )
}

function operationSecurity(
  operation: OpenApiRecord,
  document: OpenApiRecord,
): OpenApiRecord[] {
  const value = Object.hasOwn(operation, "security")
    ? operation.security
    : document.security
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const record = asRecord(entry)
        return record ? [record] : []
      })
    : []
}

function documentSecuritySchemes(document: OpenApiRecord): OpenApiRecord {
  const securitySchemes = asRecord(
    asRecord(document.components)?.securitySchemes,
  )
  return securitySchemes
    ? (asRecord(resolveOpenApiValue(securitySchemes, document)) ?? {})
    : {}
}

function buildOpenApiToolProgramAdapter(
  options: OpenApiToolProgramAdapterOptions,
): OpenApiToolProgramAdapterResult {
  const document = asRecord(options.document)
  if (!document) {
    throw new OpenApiToolProgramAdapterError({
      message: "OpenAPI document must be an object.",
    })
  }
  const version = nonEmptyString(document.openapi)
  if (!version?.startsWith("3.")) {
    throw new OpenApiToolProgramAdapterError({
      message: "OpenAPI adapter requires an OpenAPI 3.x document.",
      details: version ? { version } : {},
    })
  }
  const namespace = nonEmptyString(options.namespace)
  if (!namespace) {
    throw new OpenApiToolProgramAdapterError({
      message: "OpenAPI adapter namespace must be a non-empty string.",
    })
  }
  const paths = asRecord(document.paths)
  if (!paths) {
    throw new OpenApiToolProgramAdapterError({
      message: "OpenAPI document must declare a paths object.",
    })
  }

  const rawToolInventory: ExecutionSurfaceToolInventoryEntry[] = []
  const skippedOperations: OpenApiToolProgramSkippedOperation[] = []
  const usedOperationNames = new Set<string>()
  for (const [pathTemplate, pathItemValue] of Object.entries(paths)) {
    const pathItem = asRecord(resolveOpenApiValue(pathItemValue, document))
    if (!pathItem) continue
    for (const method of HTTP_METHODS) {
      const operation = asRecord(pathItem[method])
      if (!operation) continue
      const declaredOperationId = nonEmptyString(operation.operationId)
      const preferredName = sanitizeIdentifier(
        declaredOperationId ?? `${method}_${pathTemplate}`,
        "operation",
      )
      const operationName = uniqueArgumentName(
        preferredName,
        usedOperationNames,
      )
      const requestBody = asRecord(
        resolveOpenApiValue(operation.requestBody, document),
      )
      const parameters = mergeParameters(
        pathItem.parameters,
        operation.parameters,
        document,
      )
      const operationInput = buildOperationInput({
        parameters,
        requestBody,
        document,
      })
      if ("skippedReason" in operationInput) {
        skippedOperations.push({
          method: uppercaseHttpMethod(method),
          pathTemplate,
          ...optionalProperties(Boolean(declaredOperationId), {
            operationId: declaredOperationId,
          }),
          reason: operationInput.skippedReason,
        })
        continue
      }

      const outputJsonSchema = successfulJsonResponseSchema(
        operation.responses,
        document,
      )
      const baseUrl = operationBaseUrl({
        configuredBaseUrl: options.baseUrl,
        operation,
        pathItem,
        document,
      })
      const operationMetadata: OpenApiToolProgramOperation = {
        operationId: declaredOperationId ?? operationName,
        method: uppercaseHttpMethod(method),
        pathTemplate,
        ...optionalProperties(Boolean(nonEmptyString(operation.summary)), {
          summary: nonEmptyString(operation.summary),
        }),
        ...optionalProperties(Boolean(nonEmptyString(operation.description)), {
          description: nonEmptyString(operation.description),
        }),
        ...optionalProperties(Boolean(baseUrl), { baseUrl }),
        security: operationSecurity(operation, document),
        securitySchemes: documentSecuritySchemes(document),
      }
      const tool: ProcessorToolDefinition = {
        kind: "outer_processor_tool",
        name: operationName,
        displayName:
          nonEmptyString(operation.summary) ??
          declaredOperationId ??
          operationName,
        description: operationDescription(operation, method, pathTemplate),
        inputSchema: makeJsonSchemaParser(
          operationInput.jsonSchema,
          Predicate.isObject,
        ),
        ...optionalProperties(Boolean(outputJsonSchema), {
          outputSchema: outputJsonSchema
            ? makeJsonOutputSchema(outputJsonSchema)
            : undefined,
        }),
        effects: READ_ONLY_METHODS.has(method) ? "read_only" : "mutating",
        execute: async (args, context) => {
          const pathParameters: OpenApiRecord = {}
          const queryParameters: OpenApiRecord = {}
          const headerParameters: OpenApiRecord = {}
          const cookieParameters: OpenApiRecord = {}
          let body: OpenApiValue
          for (const binding of operationInput.bindings) {
            if (!Object.hasOwn(args, binding.argumentName)) continue
            const value = args[binding.argumentName]
            if (binding.kind === "body") {
              body = value
              continue
            }
            if (binding.parameter.location === "path") {
              pathParameters[binding.parameter.name] = value
            } else if (binding.parameter.location === "query") {
              queryParameters[binding.parameter.name] = value
            } else if (binding.parameter.location === "header") {
              headerParameters[binding.parameter.name] = value
            } else {
              cookieParameters[binding.parameter.name] = value
            }
          }
          return options.invoke(
            {
              operation: operationMetadata,
              pathParameters,
              queryParameters,
              headerParameters,
              cookieParameters,
              ...optionalProperties(body !== undefined, { body }),
            },
            context,
          )
        },
      }
      const descriptor: ProcessorToolDescriptor = {
        name: operationName,
        displayName: tool.displayName,
        description: tool.description,
        source: "service",
        serviceId: namespace,
        ...optionalProperties(Boolean(options.pluginId), {
          pluginId: options.pluginId,
        }),
        enabled: true,
      }
      rawToolInventory.push({
        tool,
        descriptor,
        policyEnabled: true,
      })
    }
  }

  return {
    rawToolInventory,
    skippedOperations,
  }
}

export function makeOpenApiToolProgramAdapter(
  options: OpenApiToolProgramAdapterOptions,
): Effect.Effect<
  OpenApiToolProgramAdapterResult,
  OpenApiToolProgramAdapterError
> {
  return Effect.try({
    try: () => buildOpenApiToolProgramAdapter(options),
    catch: (cause) =>
      cause instanceof OpenApiToolProgramAdapterError
        ? cause
        : new OpenApiToolProgramAdapterError({
            message:
              cause instanceof Error
                ? cause.message
                : "Failed to build OpenAPI Tool Program adapter.",
          }),
  })
}
