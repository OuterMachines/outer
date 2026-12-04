import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

/** Public ingress policy selected for a gateway computer. */
const GatewayExposureModeSchema = Schema.Literals([
  "private",
  "webhooks-only",
  "full-public",
])
type GatewayExposureMode = Schema.Schema.Type<typeof GatewayExposureModeSchema>

/** Validated exposure-mode config derived from computer boot configuration. */
export const GatewayExposureConfigSchema = Schema.Struct({
  mode: GatewayExposureModeSchema,
  publicIngressCapable: Schema.Boolean,
  publicExposureSecurityExitRecorded: Schema.Boolean,
})
export type GatewayExposureConfig = Schema.Schema.Type<
  typeof GatewayExposureConfigSchema
>

const GatewayExposureViolationCodeSchema = Schema.Literals([
  "public_ingress_required",
  "public_exposure_security_exit_required",
])

/** Cross-field exposure-mode validation issue. */
const GatewayExposureViolationSchema = Schema.Struct({
  code: GatewayExposureViolationCodeSchema,
  message: NonEmptyTrimmedString,
})
type GatewayExposureViolation = Schema.Schema.Type<
  typeof GatewayExposureViolationSchema
>

/** Audit record emitted before applying a consequential exposure-mode change. */

const decodeGatewayExposureConfig = Schema.decodeUnknownSync(
  GatewayExposureConfigSchema,
)

export function isGatewayExposureMode(value: string): boolean {
  return (
    value === "private" || value === "webhooks-only" || value === "full-public"
  )
}

export function isGatewayExposureBooleanString(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return (
    normalized === "true" ||
    normalized === "false" ||
    normalized === "1" ||
    normalized === "0"
  )
}

function gatewayExposureBooleanFromEnv(value: string | undefined) {
  const normalized = value?.trim().toLowerCase()
  return normalized === "true" || normalized === "1"
}

function gatewayExposureModeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): GatewayExposureMode {
  const rawMode = env.OUTER_GATEWAY_EXPOSURE_MODE?.trim() || "private"
  return Schema.decodeUnknownSync(GatewayExposureModeSchema)(rawMode)
}

export function gatewayExposureConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): GatewayExposureConfig {
  const mode = gatewayExposureModeFromEnv(env)
  return decodeGatewayExposureConfig({
    mode,
    publicIngressCapable: gatewayExposureBooleanFromEnv(
      env.OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE,
    ),
    publicExposureSecurityExitRecorded: gatewayExposureBooleanFromEnv(
      env.OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED,
    ),
  })
}

export function validateGatewayExposureConfig(
  config: GatewayExposureConfig,
): ReadonlyArray<GatewayExposureViolation> {
  const violations: GatewayExposureViolation[] = []
  if (config.mode !== "private" && !config.publicIngressCapable) {
    violations.push({
      code: "public_ingress_required",
      message:
        "Public exposure modes require a computer with the public-ingress capability.",
    })
  }
  if (
    config.mode === "full-public" &&
    !config.publicExposureSecurityExitRecorded
  ) {
    violations.push({
      code: "public_exposure_security_exit_required",
      message:
        "full-public exposure requires the public-exposure security exit record.",
    })
  }
  return violations
}
