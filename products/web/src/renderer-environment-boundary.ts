import {
  assertDeclaredRendererPublicEnvironment,
  canonicalRendererPublicConfigText,
  decodeRendererPublicConfigDocument,
  rendererPublicConfigFromDevelopmentEnvironment,
  rendererPublicEnvironmentDefinitions,
} from "@outer/services/renderer-public-config"
import { loadEnv } from "vite"

const RENDERER_ENV_INJECTION_DISABLED_PREFIX =
  "OUTER_VITE_ENV_INJECTION_DISABLED_"

export function loadWebRendererDevelopmentEnvironment(input: {
  readonly mode: string
  readonly envDir: string
}) {
  return loadEnv(input.mode, input.envDir, "VITE_OUTER_")
}

export function webRendererEnvironmentBoundary(input: {
  readonly command: "build" | "serve"
  readonly defaultsDocument: unknown
  readonly environment: Readonly<Record<string, string | undefined>>
}) {
  const defaults = decodeRendererPublicConfigDocument(input.defaultsDocument)
  assertDeclaredRendererPublicEnvironment(input.environment)
  const config =
    input.command === "serve"
      ? rendererPublicConfigFromDevelopmentEnvironment({
          defaults,
          environment: input.environment,
        })
      : defaults

  return {
    config,
    canonicalConfigText: canonicalRendererPublicConfigText(config),
    vite: {
      envDir: false,
      envPrefix: RENDERER_ENV_INJECTION_DISABLED_PREFIX,
      define: rendererPublicEnvironmentDefinitions(config),
    },
  } as const
}
