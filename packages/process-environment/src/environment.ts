import {
  FORBIDDEN_ENVIRONMENT_NAME,
  FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES,
  RuntimeExecutableEnvironmentError,
} from "#process-environment/environment-policy"
export {
  FORBIDDEN_ENVIRONMENT_NAME,
  FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES,
  RuntimeExecutableEnvironmentError,
} from "#process-environment/environment-policy"
import { createHash } from "node:crypto"
import { Brand, Effect, Schema } from "effect"

import {
  RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION,
  RuntimeExecutableEnvironmentProjectionSchema,
  type RuntimeExecutableEnvironmentProjection,
  type RuntimeExecutableEnvironmentProjectionClass,
} from "#process-environment/schemas"
export {
  RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION,
  RuntimeExecutableEnvironmentProjectionClassSchema,
  RuntimeExecutableEnvironmentEntrySchema,
  RuntimeExecutableEnvironmentProjectionSchema,
  type RuntimeExecutableEnvironmentProjection,
  type RuntimeExecutableEnvironmentProjectionData,
  type RuntimeExecutableEnvironmentProjectionClass,
} from "#process-environment/schemas"

function runtimeError(code: "invalid_environment", message: string) {
  return new RuntimeExecutableEnvironmentError({ code, message })
}

const LAUNCH_OVERRIDE_ENVIRONMENT_NAMES = new Set([
  "FORCE_COLOR",
  "HOME",
  "LANG",
  "LC_ALL",
  "NO_COLOR",
  "OUTER_PROCESS_TOOLS",
  "OUTER_USER_ZDOTDIR",
  "PATH",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "XDG_CACHE_HOME",
  "ZDOTDIR",
])
const AMBIENT_ACCOUNT_OVERRIDE_ENVIRONMENT_NAMES = new Set([
  "LOGNAME",
  "SHELL",
  "USER",
])

const RUNTIME_ENVIRONMENT_COMMON_NAMES = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "BUN_JSC_forceMiniVMMode",
  "BUN_GC_TIMER_INTERVAL",
  "OUTER_RUNTIME_SOURCE_ENTRYPOINT",
])

/**
 * Names the cell egress broker projects into an isolated cell: proxy variables
 * carrying the launch-bound proxy credential, trust-store variables pointing at
 * the launch certificate authority file, and the Git configuration count. The
 * per-entry `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` pairs are admitted by
 * `CELL_EGRESS_GIT_CONFIG_ENTRY_NAME` for the same class only; their values are
 * repository credential placeholders, never raw material.
 */
export const CELL_EGRESS_BROKER_ENVIRONMENT_NAMES = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
  "no_proxy",
  "NO_PROXY",
  "GIT_SSL_CAINFO",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_ENV_PROXY",
  "GIT_TERMINAL_PROMPT",
  "GIT_CONFIG_COUNT",
  "OUTER_CLIENT_CONFIG",
  "OUTER_API_CLIENT",
  "OUTER_API_PROCESS_CONTEXT",
] as const
/** Proxy URLs carry the launch-bound proxy credential and are redacted as secrets. */
const CELL_EGRESS_SECRET_ENVIRONMENT_NAMES = new Set<string>([
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
])
export const CELL_EGRESS_GIT_CONFIG_ENTRY_NAME =
  /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/u
const RUNTIME_ENVIRONMENT_CLASS_PATTERNS = {
  kernel_service: [],
  managed_app: [],
  mcp: [],
  sidecar: [],
  supervisor: [],
  confinement_provider_host: [],
  isolated_cell: [CELL_EGRESS_GIT_CONFIG_ENTRY_NAME],
  ambient_login_shell_bootstrap: [],
} satisfies Readonly<
  Record<RuntimeExecutableEnvironmentProjectionClass, ReadonlyArray<RegExp>>
>

const RUNTIME_ENVIRONMENT_CLASS_NAMES = {
  kernel_service: new Set([
    ...[...RUNTIME_ENVIRONMENT_COMMON_NAMES].filter((name) => name !== "HOME"),
    "OUTER_PROCESS_NAME",
    "OUTER_PRODUCT_DISTRIBUTION_FILE",
    "OUTER_PRODUCT_DISTRIBUTION_ROOT",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
  ]),
  managed_app: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "OUTER_PROCESS_NAME",
    "OUTER_PROCESS_TITLE",
    "NODE_EXTRA_CA_CERTS",
  ]),
  mcp: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "OUTER_MANAGED_PROCESS_PARENT_PID",
    "OUTER_PROCESS_NAME",
    "DEBUG",
    "FORCE_COLOR",
    "LOG_LEVEL",
    "NODE_ENV",
    "NO_COLOR",
    "PUBLIC_ROOT",
  ]),
  sidecar: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "OUTER_PROCESS_NAME",
    "FORCE_COLOR",
  ]),
  supervisor: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "OUTER_PROCESS_NAME",
  ]),
  confinement_provider_host: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "OUTER_PROCESS_NAME",
    "GIT_CONFIG_NOSYSTEM",
  ]),
  isolated_cell: new Set([
    ...RUNTIME_ENVIRONMENT_COMMON_NAMES,
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
    "OUTER_EXECUTION_ISOLATION",
    "OUTER_PLACE_PULSE",
    "OUTER_TEST_SCRATCH",
    "OUTER_PROCESS_NAME",
    "OUTER_PROCESS_TITLE",
    "OUTER_FOLDER_SOURCE",
    "OUTER_FOLDER_OUTPUT",
    "OUTER_PLUGIN_ARTIFACT_PREPARATION_INPUT",
    "OUTER_RUNTIME_ROOT",
    "OUTER_RUNNER_SERVES",
    "OUTER_TASK_HTTP_PORT",
    "OUTER_TASK_FOLDER",
    "OUTER_WITH_TASK_FOLDER",
    "OUTER_PROCESS_TOOLS",
    "OUTER_USER_ZDOTDIR",
    "XDG_CACHE_HOME",
    "ZDOTDIR",
    ...CELL_EGRESS_BROKER_ENVIRONMENT_NAMES,
  ]),
  ambient_login_shell_bootstrap: new Set([
    "OUTER_CLIENT_CONFIG",
    "OUTER_PLACE_PULSE",
    "OUTER_API_CLIENT",
    "OUTER_API_PROCESS_CONTEXT",
    "OUTER_EXECUTION_ISOLATION",
    "OUTER_RUNNER_SERVES",
    "OUTER_TEST_SCRATCH",
    "OUTER_TASK_HTTP_PORT",
    "OUTER_TASK_FOLDER",
    "OUTER_WITH_TASK_FOLDER",
    "OUTER_PROCESS_TOOLS",
    "OUTER_USER_ZDOTDIR",
    "HOME",
    "LOGNAME",
    "PATH",
    "SHELL",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USER",
    "ZDOTDIR",
  ]),
} satisfies Readonly<
  Record<RuntimeExecutableEnvironmentProjectionClass, ReadonlySet<string>>
>

/**
 * Class-scoped name admission: exact class names are admitted unless they are
 * forbidden runtime or secret-shaped names; class patterns (the cell egress
 * `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` pairs) are admitted verbatim
 * because the pattern itself is exact and the values are placeholders.
 */
function classNameAdmission(
  projectionClass: RuntimeExecutableEnvironmentProjectionClass,
) {
  const allowedNames = RUNTIME_ENVIRONMENT_CLASS_NAMES[projectionClass]
  const allowedPatterns: ReadonlyArray<RegExp> =
    RUNTIME_ENVIRONMENT_CLASS_PATTERNS[projectionClass]
  return (name: string) => {
    if (FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES.has(name)) return false
    if (allowedPatterns.some((pattern) => pattern.test(name))) return true
    return allowedNames.has(name) && !FORBIDDEN_ENVIRONMENT_NAME.test(name)
  }
}

function environmentProjectionDigest(input: {
  readonly projectionClass: RuntimeExecutableEnvironmentProjectionClass
  readonly entries: RuntimeExecutableEnvironmentProjection["entries"]
}) {
  return `sha256:${createHash("sha256")
    .update(
      JSON.stringify({
        projectionClass: input.projectionClass,
        entries: input.entries,
      }),
    )
    .digest("hex")}` as const
}

export function makeRuntimeExecutableEnvironmentProjection(input: {
  readonly projectionClass: RuntimeExecutableEnvironmentProjectionClass
  readonly managedPlatform?: Readonly<Record<string, string | undefined>>
  readonly launchDeclaration?: Readonly<Record<string, string | undefined>>
}): Effect.Effect<
  RuntimeExecutableEnvironmentProjection,
  RuntimeExecutableEnvironmentError
> {
  if (!Object.hasOwn(RUNTIME_ENVIRONMENT_CLASS_NAMES, input.projectionClass)) {
    return Effect.fail(
      runtimeError(
        "invalid_environment",
        "Runtime executable environment projection class is invalid.",
      ),
    )
  }
  const admitsName = classNameAdmission(input.projectionClass)
  const entries: Array<
    RuntimeExecutableEnvironmentProjection["entries"][number]
  > = []
  const seenNames = new Set<string>()
  for (const [source, values] of [
    [
      "managed_platform",
      input.projectionClass === "isolated_cell"
        ? {
            ...input.managedPlatform,
            BUN_RUNTIME_TRANSPILER_CACHE_PATH:
              input.managedPlatform?.BUN_RUNTIME_TRANSPILER_CACHE_PATH ?? "0",
          }
        : (input.managedPlatform ?? {}),
    ],
    ["launch_declaration", input.launchDeclaration ?? {}],
  ] as const) {
    for (const [originalName, value] of Object.entries(values)) {
      if (typeof value !== "string") continue
      const name = originalName
      if (!admitsName(name)) {
        if (source === "managed_platform") continue
        return Effect.fail(
          runtimeError(
            "invalid_environment",
            `Runtime executable ${input.projectionClass} projection does not admit ${originalName}.`,
          ),
        )
      }
      if (name === "BUN_RUNTIME_TRANSPILER_CACHE_PATH" && value !== "0") {
        return Effect.fail(
          runtimeError(
            "invalid_environment",
            "Execution cells must disable the runtime transpiler cache.",
          ),
        )
      }
      if (seenNames.has(name)) {
        const launchMayOverride =
          LAUNCH_OVERRIDE_ENVIRONMENT_NAMES.has(name) ||
          (input.projectionClass === "ambient_login_shell_bootstrap" &&
            AMBIENT_ACCOUNT_OVERRIDE_ENVIRONMENT_NAMES.has(name))
        if (source !== "launch_declaration" || !launchMayOverride) {
          return Effect.fail(
            runtimeError(
              "invalid_environment",
              `Runtime executable ${input.projectionClass} projection contains duplicate ${name}.`,
            ),
          )
        }
        const priorIndex = entries.findIndex((entry) => entry.name === name)
        if (priorIndex >= 0) entries.splice(priorIndex, 1)
        seenNames.delete(name)
      }
      seenNames.add(name)
      entries.push({
        name,
        value,
        source,
        provenance: `${input.projectionClass}:${source}:${name}`,
        redaction: CELL_EGRESS_SECRET_ENVIRONMENT_NAMES.has(name)
          ? "secret"
          : name === "HOME" ||
              name.endsWith("DIR") ||
              name.endsWith("PATH") ||
              name.endsWith("ROOT")
            ? "path"
            : name.includes("PROCESS") || name === "USER" || name === "LOGNAME"
              ? "identity"
              : "public",
      })
    }
  }
  const uniqueEntries = [...entries].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
  const digest = environmentProjectionDigest({
    projectionClass: input.projectionClass,
    entries: uniqueEntries,
  })
  return decodeEnvironmentProjection({
    schemaVersion: RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION,
    projectionId: `environment:${input.projectionClass}:${digest.slice(7)}`,
    projectionClass: input.projectionClass,
    entries: uniqueEntries,
    digest,
  })
}

const validatedEnvironmentProjection =
  Brand.nominal<RuntimeExecutableEnvironmentProjection>()

export function decodeEnvironmentProjection(
  input: unknown,
): Effect.Effect<
  RuntimeExecutableEnvironmentProjection,
  RuntimeExecutableEnvironmentError
> {
  return Schema.decodeUnknownEffect(
    RuntimeExecutableEnvironmentProjectionSchema,
    {
      onExcessProperty: "error",
    },
  )(input).pipe(
    Effect.mapError(() =>
      runtimeError(
        "invalid_environment",
        "Runtime executable environment projection is malformed.",
      ),
    ),
    Effect.flatMap((projection) => {
      const admitsName = classNameAdmission(projection.projectionClass)
      const expectedDigest = environmentProjectionDigest(projection)
      if (
        projection.digest !== expectedDigest ||
        projection.projectionId !==
          `environment:${projection.projectionClass}:${expectedDigest.slice(7)}`
      ) {
        return Effect.fail(
          runtimeError(
            "invalid_environment",
            "Runtime executable environment projection identity is invalid.",
          ),
        )
      }
      for (const entry of projection.entries) {
        if (
          !admitsName(entry.name) ||
          (entry.name === "BUN_RUNTIME_TRANSPILER_CACHE_PATH" &&
            entry.value !== "0") ||
          entry.provenance !==
            `${projection.projectionClass}:${entry.source}:${entry.name}`
        ) {
          return Effect.fail(
            runtimeError(
              "invalid_environment",
              "Runtime executable environment projection contains an inadmissible entry.",
            ),
          )
        }
      }
      return Effect.succeed(
        validatedEnvironmentProjection(
          Object.freeze({
            ...projection,
            entries: Object.freeze(
              projection.entries.map((entry) => Object.freeze({ ...entry })),
            ),
          }),
        ),
      )
    }),
  )
}

export function materializeEnvironmentProjection(
  projection: RuntimeExecutableEnvironmentProjection,
): Record<string, string> {
  return Object.fromEntries(
    projection.entries.map((entry) => [entry.name, entry.value]),
  )
}

export function projectRuntimeExecutableEnvironment(input: {
  readonly projection: RuntimeExecutableEnvironmentProjection
}): Effect.Effect<Record<string, string>, RuntimeExecutableEnvironmentError> {
  return decodeEnvironmentProjection(input.projection).pipe(
    Effect.map(materializeEnvironmentProjection),
  )
}
