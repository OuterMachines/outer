import { Option, Predicate, Schema } from "effect"
import type { PluginContributions } from "#outer/plugins/artifact-schemas"

const ActivationRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ActivationRecord = Schema.Schema.Type<typeof ActivationRecordSchema>
const ActivationUnknownArraySchema = Schema.Array(Schema.Unknown)

function recordArray(value: unknown): ReadonlyArray<ActivationRecord> {
  const decoded = Schema.decodeUnknownOption(ActivationUnknownArraySchema)(
    value,
  )
  return Option.isSome(decoded)
    ? decoded.value.flatMap((entry) => {
        const record = Schema.decodeUnknownOption(ActivationRecordSchema)(entry)
        return Option.isSome(record) ? [record.value] : []
      })
    : []
}

function stringField(
  value: ActivationRecord,
  ...fields: ReadonlyArray<string>
) {
  for (const field of fields) {
    const candidate = value[field]
    if (Predicate.isString(candidate) && candidate.trim()) {
      return candidate.trim()
    }
  }
  return null
}

function stringArray(value: unknown) {
  const decoded = Schema.decodeUnknownOption(ActivationUnknownArraySchema)(
    value,
  )
  return Option.isSome(decoded)
    ? decoded.value.flatMap((entry) =>
        Predicate.isString(entry) && entry.trim() ? [entry.trim()] : [],
      )
    : []
}

function activationEvents(value: ActivationRecord) {
  return uniqueSorted([
    ...stringArray(value.activationEvents),
    ...stringArray(value.activation),
    ...(Predicate.isString(value.activation) && value.activation.trim()
      ? [value.activation.trim()]
      : []),
  ])
}

function uniqueSorted(values: ReadonlyArray<string>) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function providerCapabilities(
  providers: PluginContributions["contributes"]["providers"],
  type: string,
): ReadonlyArray<ActivationRecord> {
  return (providers ?? []).flatMap((provider) =>
    recordArray(provider.capabilities).filter(
      (capability) => capability.type === type,
    ),
  )
}

export function inferredPluginActivationEvents(
  contributions: Pick<PluginContributions, "activationEvents" | "contributes">,
) {
  const contributes = contributions["contributes"]
  const providerContributions = recordArray(contributes.providers)
  return uniqueSorted([
    ...stringArray(contributions.activationEvents),
    ...providerContributions.flatMap((provider) =>
      stringArray(provider.activationEvents),
    ),
    ...providerContributions.flatMap((provider) =>
      recordArray(provider.capabilities).flatMap((capability) =>
        activationEvents(capability),
      ),
    ),
    ...providerCapabilities(
      contributes.providers,
      "managed_app_server",
    ).flatMap((app) => {
      const appId = stringField(app, "appId", "serverId", "id")
      return appId ? [`onEvent:${appId}`] : []
    }),
    ...providerCapabilities(contributes.providers, "execution_surface").flatMap(
      (surface) => {
        const surfaceId = stringField(surface, "surfaceId", "id")
        return surfaceId ? [`onEvent:execution_surface:${surfaceId}`] : []
      },
    ),
  ])
}
