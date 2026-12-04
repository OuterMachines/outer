import { Schema } from "effect"

export const GATEWAY_API_DISPOSITION_SCHEMA_VERSION =
  "gateway-api-disposition.v2"
export const GATEWAY_API_DISPOSITION_PATH =
  "packages/gate/src/contracts/gateway-api-disposition.json"

export const GatewayApiConsequenceClassSchema = Schema.Literals([
  "read",
  "mutation",
  "credential_mutation",
  "destructive_mutation",
])
export type GatewayApiConsequenceClass = Schema.Schema.Type<
  typeof GatewayApiConsequenceClassSchema
>

export const GatewayApiHttpMethodSchema = Schema.Literals([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
])

const NullableString = Schema.Union([Schema.String, Schema.Null])

export const GatewayApiOperationFamilySchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  authorization: Schema.String,
  effectOwner: Schema.String,
  receiptOwner: Schema.String,
  correlationOwner: Schema.String,
})
export type GatewayApiOperationFamily = Schema.Schema.Type<
  typeof GatewayApiOperationFamilySchema
>

export const GatewayApiOperationDispositionSchema = Schema.Struct({
  operationId: Schema.String,
  method: GatewayApiHttpMethodSchema,
  path: Schema.String,
  family: Schema.String,
  openApiTag: NullableString,
  requestSchema: NullableString,

  requestSchemaKind: Schema.Literals(["component", "inline", "none"]),
  responseSchema: NullableString,

  responseSchemaKind: Schema.Literals(["component", "inline", "none"]),
  consequenceClass: GatewayApiConsequenceClassSchema,
  receipt: Schema.Literals(["none", "domain"]),
  note: Schema.optional(Schema.String),
})
export type GatewayApiOperationDisposition = Schema.Schema.Type<
  typeof GatewayApiOperationDispositionSchema
>

export const GatewayApiDispositionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_API_DISPOSITION_SCHEMA_VERSION),
  sourceRevision: Schema.String,
  families: Schema.Array(GatewayApiOperationFamilySchema),
  operations: Schema.Array(GatewayApiOperationDispositionSchema),
})
export type GatewayApiDisposition = Schema.Schema.Type<
  typeof GatewayApiDispositionSchema
>

export const decodeGatewayApiDisposition = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayApiDispositionSchema),
)

export function gatewayApiDispositionIssues(
  document: GatewayApiDisposition,
): string[] {
  const issues: string[] = []
  const familyIds = new Set(document.families.map((family) => family.id))
  const operationsById = new Map<string, GatewayApiOperationDisposition>()
  const operationsByMethodPath = new Map<
    string,
    GatewayApiOperationDisposition
  >()

  for (const operation of document.operations) {
    if (operationsById.has(operation.operationId)) {
      issues.push(`duplicate operation id ${operation.operationId}`)
    }
    operationsById.set(operation.operationId, operation)
    const methodPath = `${operation.method} ${operation.path}`
    if (operationsByMethodPath.has(methodPath)) {
      issues.push(`duplicate operation method/path ${methodPath}`)
    }
    operationsByMethodPath.set(methodPath, operation)
    if (!familyIds.has(operation.family)) {
      issues.push(
        `operation ${operation.operationId} names unknown family ${operation.family}`,
      )
    }
    if (operation.method === "GET" && operation.consequenceClass !== "read") {
      issues.push(`GET operation ${operation.operationId} is not read`)
    }
    if (operation.receipt === "none" && operation.consequenceClass !== "read") {
      issues.push(`mutation ${operation.operationId} declares no receipt owner`)
    }
    if (operation.receipt !== "none" && operation.consequenceClass === "read") {
      issues.push(`read ${operation.operationId} declares a receipt owner`)
    }
    if (
      (operation.requestSchemaKind === "component") !==
      (operation.requestSchema !== null)
    ) {
      issues.push(
        `operation ${operation.operationId} request schema kind ${operation.requestSchemaKind} disagrees with its component name`,
      )
    }
    if (
      (operation.responseSchemaKind === "component") !==
      (operation.responseSchema !== null)
    ) {
      issues.push(
        `operation ${operation.operationId} response schema kind ${operation.responseSchemaKind} disagrees with its component name`,
      )
    }
  }

  return issues
}
