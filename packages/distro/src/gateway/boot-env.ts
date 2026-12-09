import {
  BOOT_CONTRACT_MODES,
  type BootContractMode,
  bootContractMode,
  isHostedBootContract,
  ProvisionedComputerPlace,
} from "@outer/gate/substrate"
import {
  GATEWAY_FRONT_ENTRANCES_ENV,
  GATEWAY_FRONT_TOKEN_ENV,
  decodeStaticFrontEntrances,
} from "@outer/gate/http"
import {
  NETWORK_OPTION_SPOOL_ENV,
  NETWORK_OPTIONS_ENV,
  NetworkOptionsOverrideSchema,
} from "@outer/gate/contracts/network-option"
import { Config, Effect, Option, Result, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { currentEmbeddedWebShell } from "#outer/runtime-executable/embedded-web-assets"
import { compiledReleaseBundlesItsPlugins } from "#outer/runtime-executable/identity"
import {
  gatewayExposureConfigFromEnv,
  isGatewayExposureBooleanString,
  isGatewayExposureMode,
  validateGatewayExposureConfig,
} from "#outer/gateway/exposure-mode"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const OUTER_BOOT_ENV_CONTRACT_ENV = ProvisionedComputerPlace.bootContract

/** Selects which boot place contract should be enforced. */
const BootEnvModeSchema = Schema.Literals(BOOT_CONTRACT_MODES)

/** Names the hosted-gateway environment variables known to the boot contract. */
const BootEnvVariableNameSchema = Schema.Literals([
  "OUTER_BOOT_ENV_CONTRACT",
  "OUTER_RUNTIME_ROOT",
  "OUTER_SHARED_DATA_DIR",
  "OUTER_GATEWAY_SQLITE_PATH",
  "OUTER_GATEWAY_HOST",
  "OUTER_GATEWAY_PORT",
  "OUTER_GATEWAY_WEBHOOK_PORT",
  "OUTER_GATEWAY_EXPOSURE_MODE",
  "OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE",
  "OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED",
  "OUTER_GATEWAY_INTERNAL_TOKEN",
  "OUTER_GATEWAY_SHUTDOWN_TOKEN",
  GATEWAY_FRONT_ENTRANCES_ENV,
  GATEWAY_FRONT_TOKEN_ENV,
  NETWORK_OPTIONS_ENV,
  NETWORK_OPTION_SPOOL_ENV,
  "OUTER_SECRET_STORE_BACKEND",
  "OUTER_SERVED_WEB_APP_ROOT",
  "OUTER_MARKETPLACE_ROOT",
  "OUTER_GATEWAY_PUBLIC_BASE_URL",
  "OUTER_PROCESS_NAME",
  ProvisionedComputerPlace.computerId,
  ProvisionedComputerPlace.displayName,
  ProvisionedComputerPlace.approverKey,
  "OUTER_LOG_STREAM_REF",
  "OUTER_BACKUP_INTERVAL_MINUTES",
  "OUTER_BACKUP_RETAIN_COUNT",
  "OUTER_BACKUP_OFFSITE_ENDPOINT",
  "OUTER_BACKUP_OFFSITE_BUCKET",
  "OUTER_BACKUP_OFFSITE_REGION",
  "OUTER_BACKUP_OFFSITE_PREFIX",
  "OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT",
  "OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT",
  "OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID",
  "OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY",
])
type BootEnvVariableName = Schema.Schema.Type<typeof BootEnvVariableNameSchema>

/** Describes one reusable validation rule for a boot environment variable. */
const BootEnvConstraintSchema = Schema.Literals([
  "non_empty",
  "absolute_path",
  "directory_exists",
  "port",
  "encrypted_file_secret_store",
  "absolute_https_url",
  "exposure_mode",
  "boolean_string",
])
type BootEnvConstraint = Schema.Schema.Type<typeof BootEnvConstraintSchema>

/** Declares one environment variable, when it is required, and how to fix it. */
const BootEnvContractEntrySchema = Schema.Struct({
  name: BootEnvVariableNameSchema,
  requiredIn: Schema.Literals([
    "always",
    "hosted",
    "hosted-compose",
    "self-host",
    "optional",
  ]),
  constraints: Schema.Array(BootEnvConstraintSchema),
  remediationHint: NonEmptyTrimmedString,
})
type BootEnvContractEntry = Schema.Schema.Type<
  typeof BootEnvContractEntrySchema
>

/** Machine-readable violation emitted by validateBootEnv. */
const BootEnvViolationSchema = Schema.Struct({
  name: BootEnvVariableNameSchema,
  code: Schema.String,
  message: NonEmptyTrimmedString,
  remediationHint: NonEmptyTrimmedString,
})
type BootEnvViolation = Schema.Schema.Type<typeof BootEnvViolationSchema>

/** Aggregated validation result for a boot place contract check. */
const BootEnvValidationResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    mode: BootEnvModeSchema,
    violations: Schema.Array(BootEnvViolationSchema),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    mode: BootEnvModeSchema,
    violations: Schema.Array(BootEnvViolationSchema),
  }),
])
type BootEnvValidationResult = Schema.Schema.Type<
  typeof BootEnvValidationResultSchema
>

const decodeBootEnvContract = Schema.decodeUnknownSync(
  Schema.Array(BootEnvContractEntrySchema),
)

type ManagedBootEnvMode = Exclude<BootContractMode, "default">
type HostedBootEnvMode = Extract<BootContractMode, "hosted" | "hosted-compose">
type BootEnvEntryRequirement = BootEnvContractEntry["requiredIn"]

function gatewayCoreBootEnvContract(
  requiredIn: ManagedBootEnvMode,
): Array<BootEnvContractEntry> {
  return [
    {
      name: "OUTER_BOOT_ENV_CONTRACT",
      requiredIn,
      constraints: ["non_empty"],
      remediationHint: `Set OUTER_BOOT_ENV_CONTRACT=${requiredIn}.`,
    },
    {
      name: "OUTER_RUNTIME_ROOT",
      requiredIn,
      constraints: ["non_empty", "absolute_path"],
      remediationHint:
        "Set OUTER_RUNTIME_ROOT to an absolute persistent runtime directory.",
    },
    {
      name: "OUTER_SHARED_DATA_DIR",
      requiredIn,
      constraints: ["non_empty", "absolute_path"],
      remediationHint:
        "Set OUTER_SHARED_DATA_DIR to an absolute persistent shared-data directory.",
    },
    {
      name: "OUTER_GATEWAY_SQLITE_PATH",
      requiredIn,
      constraints: ["non_empty", "absolute_path"],
      remediationHint:
        "Set OUTER_GATEWAY_SQLITE_PATH to an absolute persistent SQLite database path.",
    },
    {
      name: "OUTER_GATEWAY_HOST",
      requiredIn,
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_GATEWAY_HOST to the gateway bind host for the deployment.",
    },
    {
      name: "OUTER_GATEWAY_PORT",
      requiredIn,
      constraints: ["non_empty", "port"],
      remediationHint:
        "Set OUTER_GATEWAY_PORT to a TCP port number between 1 and 65535.",
    },
    {
      name: "OUTER_GATEWAY_INTERNAL_TOKEN",
      requiredIn,
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_GATEWAY_INTERNAL_TOKEN to a pinned root internal token.",
    },
    {
      name: "OUTER_GATEWAY_SHUTDOWN_TOKEN",
      requiredIn,
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_GATEWAY_SHUTDOWN_TOKEN to the token accepted by shutdown routes.",
    },
    {
      name: GATEWAY_FRONT_ENTRANCES_ENV,
      requiredIn: "optional",
      constraints: ["non_empty"],
      remediationHint: `Set ${GATEWAY_FRONT_ENTRANCES_ENV} to a JSON list of the entrances where nothing is local, each { "listen": "<host>:<port>" or "unix:<absolute path>", "scheme": "http" or "https" }.`,
    },
    {
      name: GATEWAY_FRONT_TOKEN_ENV,
      requiredIn: "optional",
      constraints: ["non_empty"],
      remediationHint: `Set ${GATEWAY_FRONT_TOKEN_ENV} to the token a forwarder presents on a unix-socket entrance in ${GATEWAY_FRONT_ENTRANCES_ENV}.`,
    },
    {
      name: NETWORK_OPTIONS_ENV,
      requiredIn: requiredIn === "self-host" ? "optional" : requiredIn,
      constraints: ["non_empty"],
      remediationHint: `Set ${NETWORK_OPTIONS_ENV} to a JSON object of network option ids, each { "on": true or false, "settings": { ... } }, applied at each start; a hosted computer turns on the option it is reached through and every other option off.`,
    },
    {
      name: NETWORK_OPTION_SPOOL_ENV,
      requiredIn: "optional",
      constraints: ["non_empty", "absolute_path"],
      remediationHint: `Set ${NETWORK_OPTION_SPOOL_ENV} to the folder where the Gateway writes each network option's state for the hosted computer's setup channel and takes a first-start credential from.`,
    },
    {
      name: "OUTER_SECRET_STORE_BACKEND",
      requiredIn,
      constraints: ["non_empty", "encrypted_file_secret_store"],
      remediationHint:
        "Set OUTER_SECRET_STORE_BACKEND=wrapped-encrypted-file for managed gateways.",
    },
    {
      name: "OUTER_SERVED_WEB_APP_ROOT",
      requiredIn,
      constraints: ["non_empty", "absolute_path", "directory_exists"],
      remediationHint:
        "Set OUTER_SERVED_WEB_APP_ROOT to the staged web dist directory.",
    },
    {
      name: "OUTER_MARKETPLACE_ROOT",
      requiredIn: requiredIn === "self-host" ? requiredIn : "optional",
      constraints: ["non_empty", "absolute_path", "directory_exists"],
      remediationHint:
        "Set OUTER_MARKETPLACE_ROOT to the staged marketplace directory.",
    },
    {
      name: ProvisionedComputerPlace.computerId,
      requiredIn: requiredIn === "hosted" ? requiredIn : "optional",
      constraints: ["non_empty"],
      remediationHint:
        "Provisioning writes OUTER_COMPUTER_ID to /etc/outer/gateway.env; without it a provisioned gateway would make a computer id provisioning cannot pair.",
    },
    {
      name: ProvisionedComputerPlace.displayName,
      requiredIn: "optional",
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_COMPUTER_DISPLAY_NAME only from hosted provisioning, to name this computer.",
    },
    {
      name: ProvisionedComputerPlace.approverKey,
      requiredIn: requiredIn === "hosted" ? requiredIn : "optional",
      constraints: ["non_empty"],
      remediationHint:
        "Provisioning writes OUTER_PAIRING_APPROVER_KEY, the computer key of the computer that approves this one, to /etc/outer/gateway.env.",
    },
    {
      name: "OUTER_LOG_STREAM_REF",
      requiredIn: "optional",
      constraints: ["non_empty", "absolute_path"],
      remediationHint:
        "Set OUTER_LOG_STREAM_REF to the placement-owned absolute log path.",
    },
  ]
}

function hostedGatewayBootEnvContract(
  mode: HostedBootEnvMode,
): Array<BootEnvContractEntry> {
  const composeOnly: BootEnvEntryRequirement =
    mode === "hosted-compose" ? mode : "optional"
  return [
    ...gatewayCoreBootEnvContract(mode),
    {
      name: "OUTER_GATEWAY_EXPOSURE_MODE",
      requiredIn: "optional",
      constraints: ["exposure_mode"],
      remediationHint:
        "Set OUTER_GATEWAY_EXPOSURE_MODE to private, webhooks-only, or full-public.",
    },
    {
      name: "OUTER_GATEWAY_WEBHOOK_PORT",
      requiredIn: "optional",
      constraints: ["non_empty", "port"],
      remediationHint:
        "Set OUTER_GATEWAY_WEBHOOK_PORT to a dedicated webhook-only TCP port.",
    },
    {
      name: "OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE",
      requiredIn: "optional",
      constraints: ["boolean_string"],
      remediationHint:
        "Set OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE=true only for computers whose provider firewall admits public ingress.",
    },
    {
      name: "OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED",
      requiredIn: "optional",
      constraints: ["boolean_string"],
      remediationHint:
        "Set OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED=true only after the public-exposure security exit record is accepted.",
    },
    {
      name: "OUTER_GATEWAY_PUBLIC_BASE_URL",
      requiredIn: "optional",
      constraints: ["non_empty", "absolute_https_url"],
      remediationHint:
        "Set OUTER_GATEWAY_PUBLIC_BASE_URL to the gateway's public HTTPS origin in the webhooks-only and full-public modes; in the private mode the network option gives the computer's address.",
    },
    {
      name: "OUTER_PROCESS_NAME",
      requiredIn: composeOnly,
      constraints: ["non_empty"],
      remediationHint: "Set OUTER_PROCESS_NAME to the hosted process label.",
    },
    {
      name: "OUTER_BACKUP_INTERVAL_MINUTES",
      requiredIn: mode,
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_BACKUP_INTERVAL_MINUTES for the hosted computer's scheduled on-computer snapshots.",
    },
    {
      name: "OUTER_BACKUP_RETAIN_COUNT",
      requiredIn: mode,
      constraints: ["non_empty"],
      remediationHint:
        "Set OUTER_BACKUP_RETAIN_COUNT for the hosted computer's scheduled on-computer snapshots.",
    },
    {
      name: "OUTER_BACKUP_OFFSITE_ENDPOINT",
      requiredIn: composeOnly,
      constraints: ["non_empty", "absolute_https_url"],
      remediationHint:
        "Set OUTER_BACKUP_OFFSITE_ENDPOINT to the hosted backup endpoint.",
    },
    ...(
      [
        "OUTER_BACKUP_OFFSITE_BUCKET",
        "OUTER_BACKUP_OFFSITE_REGION",
        "OUTER_BACKUP_OFFSITE_PREFIX",
        "OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT",
        "OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT",
        "OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID",
        "OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY",
      ] as const
    ).map(
      (name): BootEnvContractEntry => ({
        name,
        requiredIn: composeOnly,
        constraints: ["non_empty"],
        remediationHint: `Set ${name} for off-site backups.`,
      }),
    ),
  ]
}

const HOSTED_GATEWAY_BOOT_ENV_CONTRACT = decodeBootEnvContract(
  hostedGatewayBootEnvContract("hosted"),
)

const HOSTED_COMPOSE_GATEWAY_BOOT_ENV_CONTRACT = decodeBootEnvContract(
  hostedGatewayBootEnvContract("hosted-compose"),
)

/** Self-host boot place contract for local durable deployments. */
const SELF_HOST_GATEWAY_BOOT_ENV_CONTRACT = decodeBootEnvContract(
  gatewayCoreBootEnvContract("self-host"),
)

export function bootEnvContractForMode(
  mode: BootContractMode,
): ReadonlyArray<BootEnvContractEntry> {
  switch (mode) {
    case "self-host":
      return SELF_HOST_GATEWAY_BOOT_ENV_CONTRACT
    case "hosted-compose":
      return HOSTED_COMPOSE_GATEWAY_BOOT_ENV_CONTRACT
    default:
      return HOSTED_GATEWAY_BOOT_ENV_CONTRACT
  }
}

type BootEnvInput = Record<string, string | undefined>
export type { BootEnvInput }

export type BootResourceCapabilities = {
  readonly embeddedWebShell: boolean
  readonly bundledPlugins: boolean
}

/** Startup error raised when hosted mode receives an invalid boot env. */
export class OuterGatewayBootEnvError extends Schema.TaggedError<OuterGatewayBootEnvError>()(
  "OuterGatewayBootEnvError",
  {
    message: NonEmptyTrimmedString,
    mode: BootEnvModeSchema,
    violations: Schema.Array(BootEnvViolationSchema),
  },
) {}

function envValue(env: BootEnvInput, name: BootEnvVariableName): string {
  return env[name]?.trim() ?? ""
}

function requiredForMode(
  entry: BootEnvContractEntry,
  mode: BootContractMode,
): boolean {
  return entry.requiredIn === "always" || entry.requiredIn === mode
}

function violation(input: {
  readonly entry: BootEnvContractEntry
  readonly code: string
  readonly message: string
}): BootEnvViolation {
  return {
    name: input.entry.name,
    code: input.code,
    message: input.message,
    remediationHint: input.entry.remediationHint,
  }
}

function validPort(value: string): boolean {
  if (!/^\d+$/.test(value)) return false
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65_535
}

function validAbsoluteHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "https:" && Boolean(url.hostname)
  } catch {
    return false
  }
}

function directoryExists(value: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const stat = yield* fileSystem.stat(value).pipe(Effect.option)
    return stat._tag === "Some" && stat.value.type === "Directory"
  })
}

function validateConstraint(input: {
  readonly entry: BootEnvContractEntry
  readonly value: string
  readonly constraint: BootEnvConstraint
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    switch (input.constraint) {
      case "non_empty":
        return input.value
          ? []
          : [
              violation({
                entry: input.entry,
                code: "missing",
                message: `${input.entry.name} is required.`,
              }),
            ]
      case "absolute_path":
        return path.isAbsolute(input.value)
          ? []
          : [
              violation({
                entry: input.entry,
                code: "not_absolute",
                message: `${input.entry.name} must be an absolute path.`,
              }),
            ]
      case "directory_exists": {
        if (!path.isAbsolute(input.value)) return []
        const exists = yield* directoryExists(input.value)
        return exists
          ? []
          : [
              violation({
                entry: input.entry,
                code: "directory_missing",
                message: `${input.entry.name} must point at an existing directory.`,
              }),
            ]
      }
      case "port":
        return validPort(input.value)
          ? []
          : [
              violation({
                entry: input.entry,
                code: "invalid_port",
                message: `${input.entry.name} must be a TCP port between 1 and 65535.`,
              }),
            ]
      case "encrypted_file_secret_store":
        return input.value === "wrapped-encrypted-file"
          ? []
          : [
              violation({
                entry: input.entry,
                code: "invalid_secret_store_backend",
                message:
                  "OUTER_SECRET_STORE_BACKEND must be wrapped-encrypted-file in hosted mode.",
              }),
            ]
      case "absolute_https_url":
        return validAbsoluteHttpsUrl(input.value)
          ? []
          : [
              violation({
                entry: input.entry,
                code: "invalid_https_url",
                message: `${input.entry.name} must be an absolute HTTPS URL.`,
              }),
            ]
      case "exposure_mode":
        return isGatewayExposureMode(input.value)
          ? []
          : [
              violation({
                entry: input.entry,
                code: "invalid_exposure_mode",
                message:
                  "OUTER_GATEWAY_EXPOSURE_MODE must be private, webhooks-only, or full-public.",
              }),
            ]
      case "boolean_string":
        return isGatewayExposureBooleanString(input.value)
          ? []
          : [
              violation({
                entry: input.entry,
                code: "invalid_boolean",
                message: `${input.entry.name} must be true, false, 1, or 0.`,
              }),
            ]
    }
    return input.constraint satisfies never
  })
}

function validateGatewayExposureBootEnv(
  env: BootEnvInput,
): ReadonlyArray<BootEnvViolation> {
  const rawMode = envValue(env, "OUTER_GATEWAY_EXPOSURE_MODE")
  if (rawMode && !isGatewayExposureMode(rawMode)) return []
  const rawPublicIngress = envValue(
    env,
    "OUTER_COMPUTER_PUBLIC_INGRESS_CAPABLE",
  )
  if (rawPublicIngress && !isGatewayExposureBooleanString(rawPublicIngress)) {
    return []
  }
  const rawPublicExposureSecurityExitRecorded = envValue(
    env,
    "OUTER_GATEWAY_PUBLIC_EXPOSURE_SECURITY_EXIT_RECORDED",
  )
  if (
    rawPublicExposureSecurityExitRecorded &&
    !isGatewayExposureBooleanString(rawPublicExposureSecurityExitRecorded)
  )
    return []

  const config = gatewayExposureConfigFromEnv(env)
  return validateGatewayExposureConfig(config).map((exposureViolation) => ({
    name: "OUTER_GATEWAY_EXPOSURE_MODE",
    code: exposureViolation.code,
    message: exposureViolation.message,
    remediationHint:
      "Use private mode by default; public modes require public-ingress capability, and full-public additionally requires the public-exposure security exit record.",
  }))
}

function validateFrontEntranceBootEnv(
  env: BootEnvInput,
): ReadonlyArray<BootEnvViolation> {
  const decoded = decodeStaticFrontEntrances({
    entrances: env[GATEWAY_FRONT_ENTRANCES_ENV],
    token: env[GATEWAY_FRONT_TOKEN_ENV],
  })
  if (Result.isSuccess(decoded)) return []
  return [
    {
      name: decoded.failure.variable,
      code: "invalid_front_entrances",
      message: decoded.failure.message,
      remediationHint: `Give ${GATEWAY_FRONT_ENTRANCES_ENV} a JSON list of { "listen", "scheme" } entries, and ${GATEWAY_FRONT_TOKEN_ENV} when one listens on a unix socket.`,
    },
  ]
}

const decodeNetworkOptionsOverride = Schema.decodeUnknownOption(
  Schema.fromJsonString(NetworkOptionsOverrideSchema),
)

function validateNetworkOptionsBootEnv(
  env: BootEnvInput,
): ReadonlyArray<BootEnvViolation> {
  const text = env[NETWORK_OPTIONS_ENV]?.trim() ?? ""
  if (text === "" || Option.isSome(decodeNetworkOptionsOverride(text)))
    return []
  return [
    {
      name: NETWORK_OPTIONS_ENV,
      code: "invalid_network_options",
      message: `${NETWORK_OPTIONS_ENV} must be a JSON object of network option ids, each with an optional on of true or false and optional settings of text, number or true or false values.`,
      remediationHint: `Give ${NETWORK_OPTIONS_ENV} a JSON object such as { "network": { "on": true, "settings": { "port": 4040 } } }.`,
    },
  ]
}

/** Validates boot env data and reports every violation instead of failing fast. */
export function validateBootEnv(input: {
  readonly env: BootEnvInput
  readonly mode: BootContractMode
  readonly capabilities?: BootResourceCapabilities
}) {
  return Effect.gen(function* () {
    const violations: BootEnvViolation[] = []
    const capabilities = input.capabilities ?? {
      embeddedWebShell: currentEmbeddedWebShell() !== null,
      bundledPlugins: compiledReleaseBundlesItsPlugins(),
    }

    for (const entry of bootEnvContractForMode(input.mode)) {
      const value = envValue(input.env, entry.name)
      const embeddedAuthority =
        entry.name === "OUTER_SERVED_WEB_APP_ROOT" &&
        capabilities.embeddedWebShell
      if (embeddedAuthority) {
        if (value) {
          violations.push(
            violation({
              entry,
              code: "compiled_resource_override",
              message: `${entry.name} is forbidden when the compiled release owns this resource.`,
            }),
          )
        }
        continue
      }
      const bundledMarketplace =
        entry.name === "OUTER_MARKETPLACE_ROOT" && capabilities.bundledPlugins
      if (!value && (bundledMarketplace || !requiredForMode(entry, input.mode)))
        continue

      for (const constraint of entry.constraints) {
        const result = yield* validateConstraint({ entry, value, constraint })
        violations.push(...result)
        if (!value) break
      }
    }
    if (input.mode === "hosted" || input.mode === "hosted-compose") {
      violations.push(...validateGatewayExposureBootEnv(input.env))
    }
    violations.push(...validateFrontEntranceBootEnv(input.env))
    violations.push(...validateNetworkOptionsBootEnv(input.env))

    return Schema.decodeUnknownSync(BootEnvValidationResultSchema)({
      ok: violations.length === 0,
      mode: input.mode,
      violations,
    })
  })
}

/** Resolves the startup validation mode from OUTER_BOOT_ENV_CONTRACT. */
export function resolveBootEnvMode(
  env: BootEnvInput = process.env,
): BootContractMode {
  return bootContractMode(env[OUTER_BOOT_ENV_CONTRACT_ENV])
}

export const personalHost: Effect.Effect<boolean> = Effect.gen(function* () {
  const contract = yield* Config.String(OUTER_BOOT_ENV_CONTRACT_ENV).pipe(
    Config.withDefault(""),
  )
  const fleetRelease = yield* Config.String(
    "OUTER_FLEET_GATEWAY_RELEASE_TARGET",
  ).pipe(Config.withDefault(""))
  return !isHostedBootContract(contract) && fleetRelease.trim() === ""
}).pipe(Effect.orElseSucceed(() => false))

/** Formats a complete boot-env violation report for logs and startup errors. */
export function bootEnvValidationReport(
  result: BootEnvValidationResult,
): string {
  if (result.ok) return "Outer gateway boot place is valid."
  const heading = (() => {
    switch (result.mode) {
      case "hosted":
        return "Outer hosted gateway boot place is invalid:"
      case "hosted-compose":
        return "Outer hosted compose gateway boot place is invalid:"
      case "self-host":
        return "Outer self-host gateway boot place is invalid:"
      default:
        return "Outer gateway boot place warnings:"
    }
  })()
  return [
    heading,
    ...result.violations.map(
      (violation) =>
        `- ${violation.name}: ${violation.message} ${violation.remediationHint}`,
    ),
  ].join("\n")
}

/** Applies the boot-env contract as the gateway startup gate. */
export function validateOuterGatewayBootEnv(input?: {
  readonly env?: BootEnvInput
  readonly mode?: BootContractMode
  readonly capabilities?: BootResourceCapabilities
}) {
  return Effect.gen(function* () {
    const env = input?.env ?? process.env
    const mode = input?.mode ?? resolveBootEnvMode(env)
    const result = yield* validateBootEnv({
      env,
      mode,
      capabilities: input?.capabilities,
    })
    if (result.ok) return yield* Effect.void

    const message = bootEnvValidationReport(result)
    if (mode !== "default") {
      return yield* Effect.fail(
        new OuterGatewayBootEnvError({
          message,
          mode,
          violations: result.violations,
        }),
      )
    }

    yield* Effect.logWarning(message)
    return yield* Effect.void
  })
}
