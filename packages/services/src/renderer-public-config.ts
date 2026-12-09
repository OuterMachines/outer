import { Schema } from "effect"

export const RENDERER_PUBLIC_CONFIG_SCHEMA_VERSION =
  "outer.renderer-public-config.v1" as const
export const RENDERER_PUBLIC_ENV_PREFIX = "VITE_OUTER_" as const
export const RENDERER_PUBLIC_ENV_NAMES = [
  "VITE_OUTER_PUBLIC_POSTHOG_PROJECT_TOKEN",
  "VITE_OUTER_PUBLIC_POSTHOG_HOST",
] as const
export const RENDERER_PUBLIC_PROJECT_TOKEN_MAX_LENGTH = 4_096
export const RENDERER_PUBLIC_ORIGIN_MAX_LENGTH = 2_048
export const RENDERER_PUBLIC_CONFIG_MAX_BYTES = 8_192

const NullableNonEmptyStringSchema = Schema.NullOr(
  Schema.Trim.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RENDERER_PUBLIC_PROJECT_TOKEN_MAX_LENGTH),
  ),
)
function exactHttpOriginIssue(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "Renderer public origins must use HTTP or HTTPS."
    }
    return value === url.origin
      ? undefined
      : "Renderer public origins must be canonical origins without credentials, paths, queries, or fragments."
  } catch {
    return "Renderer public origins must be valid canonical HTTP(S) origins."
  }
}

const NullableHttpOriginSchema = Schema.NullOr(
  Schema.Trim.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(RENDERER_PUBLIC_ORIGIN_MAX_LENGTH),
    Schema.makeFilter(exactHttpOriginIssue),
  ),
)

export const RendererPublicConfigSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RENDERER_PUBLIC_CONFIG_SCHEMA_VERSION),
  analytics: Schema.Struct({
    posthogProjectToken: NullableNonEmptyStringSchema,
    posthogHost: NullableHttpOriginSchema,
  }).check(
    Schema.makeFilter((analytics) =>
      (analytics.posthogProjectToken === null) ===
      (analytics.posthogHost === null)
        ? undefined
        : "PostHog renderer configuration must be all-null or all-present.",
    ),
  ),
})
export type RendererPublicConfig = Schema.Schema.Type<
  typeof RendererPublicConfigSchema
>
export const RendererPublicConfigBoundaryInputSchema = Schema.Unknown
export type RendererPublicConfigBoundaryInput = Schema.Schema.Type<
  typeof RendererPublicConfigBoundaryInputSchema
>

const decodeRendererPublicConfig = Schema.decodeUnknownSync(
  RendererPublicConfigSchema,
  { onExcessProperty: "error" },
)

const declaredRendererPublicEnvironmentNames = new Set<string>(
  RENDERER_PUBLIC_ENV_NAMES,
)

function normalizedOptionalEnvironmentValue(value: string | undefined) {
  const normalized = value?.trim()
  return normalized ? normalized : null
}

export function assertDeclaredRendererPublicEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  const unknown = Object.keys(environment)
    .filter(
      (name) =>
        name.startsWith(RENDERER_PUBLIC_ENV_PREFIX) &&
        !declaredRendererPublicEnvironmentNames.has(name),
    )
    .sort()
  if (unknown.length > 0) {
    throw new Error(
      `Unknown Outer renderer public configuration: ${unknown.join(", ")}. Renderer values are public bundle content; declare and schema-validate them before use, and never place secrets in VITE_* variables.`,
    )
  }
}

export function decodeRendererPublicConfigDocument(
  input: RendererPublicConfigBoundaryInput,
) {
  return decodeRendererPublicConfig(input)
}

export function rendererPublicConfigFromDevelopmentEnvironment(input: {
  readonly defaults: RendererPublicConfig
  readonly environment: Readonly<Record<string, string | undefined>>
}) {
  assertDeclaredRendererPublicEnvironment(input.environment)
  return decodeRendererPublicConfig({
    schemaVersion: RENDERER_PUBLIC_CONFIG_SCHEMA_VERSION,
    analytics: {
      posthogProjectToken:
        normalizedOptionalEnvironmentValue(
          input.environment.VITE_OUTER_PUBLIC_POSTHOG_PROJECT_TOKEN,
        ) ?? input.defaults.analytics.posthogProjectToken,
      posthogHost:
        normalizedOptionalEnvironmentValue(
          input.environment.VITE_OUTER_PUBLIC_POSTHOG_HOST,
        ) ?? input.defaults.analytics.posthogHost,
    },
  })
}

export function canonicalRendererPublicConfigText(
  input: RendererPublicConfigBoundaryInput,
) {
  const decoded = decodeRendererPublicConfig(input)
  const canonicalText = `${JSON.stringify({
    schemaVersion: decoded.schemaVersion,
    analytics: {
      posthogProjectToken: decoded.analytics.posthogProjectToken,
      posthogHost: decoded.analytics.posthogHost,
    },
  })}\n`
  if (
    new TextEncoder().encode(canonicalText).byteLength >
    RENDERER_PUBLIC_CONFIG_MAX_BYTES
  ) {
    throw new Error(
      `Renderer public configuration exceeds ${RENDERER_PUBLIC_CONFIG_MAX_BYTES} canonical bytes.`,
    )
  }
  return canonicalText
}

export function rendererPublicEnvironmentDefinitions(
  input: RendererPublicConfig,
) {
  return {
    "import.meta.env.VITE_OUTER_PUBLIC_POSTHOG_PROJECT_TOKEN": JSON.stringify(
      input.analytics.posthogProjectToken ?? "",
    ),
    "import.meta.env.VITE_OUTER_PUBLIC_POSTHOG_HOST": JSON.stringify(
      input.analytics.posthogHost ?? "",
    ),
  } as const
}
