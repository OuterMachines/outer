import { Predicate, Schema } from "effect"

const OpenApiRecordSchema = Schema.Record(Schema.String, Schema.Json)

const retiredSessionProductPaths = new Set([
  "/gateway/v1/internal/session",
  "/gateway/v1/internal/session/{sessionId}",
  "/gateway/v1/internal/session/{sessionId}/message",
  "/gateway/v1/internal/session/{sessionId}/fork",
  "/gateway/v1/internal/session/{sessionId}/rewind",
  "/gateway/v1/internal/session/{sessionId}/archive",
  "/gateway/v1/internal/session/{sessionId}/abort",
  "/gateway/v1/internal/session/{sessionId}/uploads",
])

const retiredTargetFieldNames = new Set(["disposition"])

const retiredOpenApiSessionProductSchemas = new Set([
  "Session",
  "SessionAbortAccepted",
  "SessionForkInput",
  "SessionMutation",
  "SessionPromptInput",
  "SessionPromptModeId",
  "SessionPromptPartInput",
  "SessionPromptPermissionProviderId",
  "SessionRenameInput",
  "SessionRewindInput",
  "SessionRewindMutation",
  "SessionUpload",
  "SessionUploadedFile",
])

const retiredOpenApiRuntimeSessionRunSchemas = new Set([
  "RuntimeEventEnvelope.runtime.session_run.lock_conflict",
  "RuntimeEventEnvelope.runtime.session_run.lock_acquired",
])

const retiredOpenApiConversationSessionEventPattern =
  /^RuntimeEventEnvelope\.runtime\.session\.[a-z_]+$/

const retiredOpenApiSchemaNames = new Set([
  ...retiredOpenApiSessionProductSchemas,
  ...retiredOpenApiRuntimeSessionRunSchemas,
])

function isRecord(
  value: Schema.Json | undefined,
): value is Record<string, Schema.Json> {
  return Predicate.isObject(value)
}

function schemaRefName(value: Schema.Json): string | null {
  if (!isRecord(value)) return null
  const ref = value.$ref
  if (!Predicate.isString(ref)) return null
  const prefix = "#/components/schemas/"
  return ref.startsWith(prefix) ? ref.slice(prefix.length) : null
}

function isRetiredSchemaName(name: string) {
  return (
    retiredOpenApiSchemaNames.has(name) ||
    retiredOpenApiConversationSessionEventPattern.test(name)
  )
}

function shouldRemoveSchemaRef(value: Schema.Json) {
  const name = schemaRefName(value)
  return name !== null && isRetiredSchemaName(name)
}

function sanitizeOpenApiValue(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      shouldRemoveSchemaRef(item) ||
      (Predicate.isString(item) && retiredTargetFieldNames.has(item))
        ? []
        : [sanitizeOpenApiValue(item)],
    )
  }
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) => {
      if (retiredTargetFieldNames.has(key) || shouldRemoveSchemaRef(child)) {
        return []
      }
      return [[key, sanitizeOpenApiValue(child)]]
    }),
  )
}

function withoutRetiredPaths(paths: Schema.Json | undefined) {
  if (!isRecord(paths)) return paths
  return Object.fromEntries(
    Object.entries(paths).filter(
      ([path]) => !retiredSessionProductPaths.has(path),
    ),
  )
}

function withoutRetiredSchemas(components: Schema.Json | undefined) {
  if (!isRecord(components)) return components
  const schemas = isRecord(components.schemas) ? components.schemas : undefined
  if (!schemas) return components
  return Object.fromEntries([
    ...Object.entries(components).filter(([key]) => key !== "schemas"),
    [
      "schemas",
      Object.fromEntries(
        Object.entries(schemas).filter(([name]) => !isRetiredSchemaName(name)),
      ),
    ],
  ])
}

function withoutRetiredTags(tags: Schema.Json | undefined) {
  if (!Array.isArray(tags)) return tags
  return tags.filter((tag) => !isRecord(tag) || tag.name !== "session")
}

export function sanitizeOuterOpenApi(input: unknown) {
  const decoded = Schema.decodeUnknownSync(OpenApiRecordSchema)(input)
  const openApi = Schema.decodeUnknownSync(OpenApiRecordSchema)(
    sanitizeOpenApiValue(structuredClone(decoded)),
  )
  return {
    ...openApi,
    paths: withoutRetiredPaths(openApi.paths),
    components: withoutRetiredSchemas(openApi.components),
    tags: withoutRetiredTags(openApi.tags),
  }
}
