import { createHash } from "node:crypto"
import { Brand, Effect, Record, Schema } from "effect"
import {
  FORBIDDEN_ENVIRONMENT_NAME,
  FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES,
  RuntimeExecutableEnvironmentError,
} from "#process-environment/environment"
import {
  RUNTIME_PACK_CHILD_HOST_NAMES,
  RUNTIME_PACK_CHILD_PLUGIN_PLATFORM_NAMES,
  runtimePackCellEgressEnvironmentName,
  runtimePackDeclarableEnvironmentName,
  runtimePackNonCredentialReservedName,
  runtimePackReservedEnvironmentName,
} from "#process-environment/runtime-pack-child"

export const EXPLICIT_PROCESS_ENVIRONMENT_SCHEMA_VERSION =
  "explicit-process-environment.v1" as const
export const RUNTIME_PACK_WITNESS_ENVIRONMENT_SCHEMA_VERSION =
  "runtime-pack-witness-environment.v1" as const
const HOST_PROCESS_ENVIRONMENT_SCHEMA_VERSION =
  "host-process-environment.v1" as const

const platformNames = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "USER",
  "LOGNAME",
  "SHELL",
  "TZ",
] as const
const acceptanceRuntimeNames = [
  ...platformNames,
  "OUTER_RUNTIME_ROOT",
  "OUTER_GATEWAY_SQLITE_PATH",
  "OUTER_SHARED_DATA_DIR",
  "OUTER_SHARED_STORE_DIR",
  "OUTER_SHARED_WORKSPACES_DIR",
  "OUTER_PRODUCT_DISTRIBUTION_FILE",
  "OUTER_PRODUCT_DISTRIBUTION_ROOT",
  "OUTER_SECRET_STORE_BACKEND",
] as const
const volumeSettings = [
  "OUTER_VOLUME_REGISTRATION",
  "OUTER_VOLUME_MOVES",
] as const
export function gatewayVolumeSettings(
  environment: Readonly<Record<string, string | undefined>>,
) {
  return Object.fromEntries(
    volumeSettings.map((name) => [name, environment[name]]),
  )
}

const traceSettings = [
  "OUTER_TRACE_SCOPE",
  "OTEL_SDK_DISABLED",
  "OTEL_TRACES_EXPORTER",
  "OTEL_TRACES_SAMPLER",
  "OTEL_TRACES_SAMPLER_ARG",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_TIMEOUT",
  "OTEL_EXPORTER_OTLP_TRACES_TIMEOUT",
  "OTEL_BSP_SCHEDULE_DELAY",
  "OTEL_BSP_MAX_QUEUE_SIZE",
  "OTEL_BSP_MAX_EXPORT_BATCH_SIZE",
  "OTEL_BSP_EXPORT_TIMEOUT",
] as const

export function gatewayTraceSettings(
  environment: Readonly<Record<string, string | undefined>>,
) {
  if (
    !environment.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() &&
    !environment.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim()
  )
    return {}
  return Object.fromEntries(
    traceSettings.map((name) => [name, environment[name]]),
  )
}

const hostEnvironmentNames = {
  environment_driver: [
    ...acceptanceRuntimeNames,
    ...volumeSettings,
    "OUTER_NETWORK_HOSTNAME",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    "OUTER_GATEWAY_HOST",
    "OUTER_GATEWAY_PORT",
    "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_GATEWAY_RATE_LIMIT_CONNECTIVITY_HANDSHAKE_MAX_REQUESTS",
    "OUTER_GATEWAY_PUBLIC_BASE_URL",
    "OUTER_GATEWAY_FRONT_ENTRANCES",
    "OUTER_GATEWAY_FRONT_TOKEN",
    "OUTER_GATEWAY_INTERNAL_TOKEN",
    "OUTER_GATEWAY_SHUTDOWN_TOKEN",
    "OUTER_GATEWAY_UPDATE_PROBATION",
    "OUTER_UPDATE_SPOOL",
    "OUTER_NETWORK_OPTIONS",
    "NODE_EXTRA_CA_CERTS",
    "OUTER_SECRET_STORE_WRAP_SOURCE",
    "OUTER_SECRET_STORE_WRAP_PASSPHRASE",
    "OUTER_PROCESS_NAME",
    "OUTER_TEST_SCRATCH",
    "OUTER_COMPUTER_ID",
    "OUTER_COMPUTER_DISPLAY_NAME",
    "OUTER_SERVED_WEB_APP_ROOT",
    "OUTER_DEV_MANAGED_POLICY_PATH",
    "OUTER_MARKETPLACE_CATALOG_URL",
    "OUTER_PLACE_RELEASE_URL",
    "OUTER_PLACE_SIGNING_KEY_SHA256",
    "OUTER_BACKUP_INTERVAL_MINUTES",
    "OUTER_BACKUP_RETAIN_COUNT",
    "OUTER_BACKUP_ROOT",
    "OUTER_TRACE_SCOPE",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_BSP_MAX_QUEUE_SIZE",
    "OTEL_BSP_SCHEDULE_DELAY",
    "LOG_LEVEL",
    "BUN_OPTIONS",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR",
  ],
  dynamic_context: [...platformNames, "OUTER_PROJECT_DIR", "OUTER_SKILL_DIR"],
  platform_observation: ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"],
  artifact_builder: [
    ...platformNames,
    "NODE_ENV",
    "XDG_CACHE_HOME",
    "NPM_CONFIG_CACHE",
    "CI",
    "FORCE_COLOR",
    "NO_COLOR",
    "DEVELOPER_DIR",
    "SDKROOT",
    "GOOS",
    "GOARCH",
    "CGO_ENABLED",
    "GO111MODULE",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    "VISOR_SCENARIO_ROOT",
    "VISOR_SCENARIO_BIN",
    "VISOR_SCENARIO_IMAGE_INPUTS",
  ],
  client_acceptance: [
    ...traceSettings,
    ...acceptanceRuntimeNames,
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    "NODE_ENV",
    "OUTER_GATEWAY_CORS_ORIGINS",
    "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_PROCESS_NAME",
    "OUTER_WEB_DEV_GATEWAY_HOST",
    "OUTER_WEB_DEV_GATEWAY_PORT",
    "OUTER_WEB_DEV_GATEWAY_URL",
    "OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_WEB_DEV_PROXY",
    "OUTER_WEB_SHELL_MODE",
  ],
  desktop_builder: [
    ...platformNames,
    "NODE_ENV",
    "CI",
    "DEVELOPER_DIR",
    "SDKROOT",
    "OUTER_DESKTOP_RELEASE_ROOT",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    "OUTER_DESKTOP_UPDATE_CHANNEL",
    "OUTER_DESKTOP_SIGNED",
    "OUTER_DESKTOP_LINUX_TARGETS",
    "OUTER_DESKTOP_STAGE_RESOURCES_ROOT",
    "APPLE_SIGN_IDENTITY",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_KEYCHAIN_PROFILE",
    "APPLE_KEYCHAIN",
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "CSC_NAME",
    "CSC_IDENTITY_AUTO_DISCOVERY",
    "GH_TOKEN",
    "npm_config_cache",
    "npm_config_userconfig",
  ],
  desktop_development: [
    "OUTER_TRACE_ENVIRONMENT",
    ...traceSettings,
    "OUTER_DESKTOP_BACKEND_MODE",
    "BUN_JSC_forceMiniVMMode",
    ...platformNames,
    "ELECTRON_RENDERER_URL",
    "OUTER_DESKTOP_UPDATE_URL",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "XDG_SESSION_TYPE",
    "XDG_CURRENT_DESKTOP",
    "DESKTOP_SESSION",
    "KDE_FULL_SESSION",
    "KDE_SESSION_VERSION",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "NODE_ENV",
    "CI",
    "DEVELOPER_DIR",
    "SDKROOT",
    "OUTER_CLI_STATE_DIR",
    "OUTER_DESKTOP_STATE_ROOT",
    "OUTER_GATEWAY_HOST",
    "OUTER_GATEWAY_HOST_LIFETIME",
    "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_GATEWAY_INTERNAL_TOKEN",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    "OUTER_DESKTOP_APP_URL",
    "OUTER_DESKTOP_WEB_DEV_PORT",
    "OUTER_WEB_DEV_GATEWAY_URL",
    "OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_GATEWAY_PORT",
    "OUTER_LOG_DIR",
    "OUTER_RUNTIME_ROOT",
    "OUTER_SECRET_STORE_BACKEND",
    "OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET",
    "OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET",
    "OUTER_DESKTOP_STARTUP_RUN_ID",
    "OUTER_GATEWAY_PARENT_PID",
    "OUTER_PRODUCT_DISTRIBUTION_FILE",
    "OUTER_PRODUCT_DISTRIBUTION_ROOT",
    "OUTER_RUNTIME_SOURCE_ENTRYPOINT",
    "OUTER_DESKTOP_DEV_APP_BUNDLE_PATH",
    "ELECTRON_EXEC_PATH",
  ],
  test_coordinator: [
    ...platformNames,
    "NODE_ENV",
    "CI",
    "FORCE_COLOR",
    "NO_COLOR",
    "TERM",
    "OUTER_TEST_BASE",
    "OUTER_TEST_MAX_WORKERS",
    "OUTER_DISTRO_TEST_MAX_WORKERS",
  ],
  release_publisher: [
    ...platformNames,
    "CI",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_HOST",
    "GIT_INDEX_FILE",
    "SSH_AUTH_SOCK",
    "GIT_TERMINAL_PROMPT",
  ],
  artifact_acceptance: [...platformNames, "TERM"],
  outer_cli_acceptance: [
    ...platformNames,
    "OUTER_RUNTIME_ROOT",
    "OUTER_ENV_HANDLE",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
  ],
  desktop_update_acceptance: [
    ...platformNames,
    "DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "APPIMAGE_EXTRACT_AND_RUN",
    "OUTER_DESKTOP_UPDATE_URL",
    "OUTER_DESKTOP_UPDATE_ACCEPTANCE_RUN",
    "OUTER_DESKTOP_MOCK_UPDATE_SERVER_ROOT",
    "OUTER_DESKTOP_MOCK_UPDATE_SERVER_PORT",
  ],
  web_transfer_check: [
    ...platformNames,
    "OUTER_ENV_HANDLE",
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
  ],
  interactive_editor: [...platformNames, "TERM", "COLORTERM"],
  desktop_opener: [
    ...platformNames,
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ],
  desktop_integration: [
    ...platformNames,
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_CURRENT_DESKTOP",
    "XDG_SESSION_DESKTOP",
    "XDG_DATA_HOME",
    "XDG_DATA_DIRS",
    "XDG_CONFIG_HOME",
    "XDG_CONFIG_DIRS",
    "HYPRLAND_INSTANCE_SIGNATURE",
  ],
  gateway_host: [
    ...traceSettings,
    ...platformNames,
    ...volumeSettings,
    "XDG_STATE_HOME",
    "BUN_JSC_forceMiniVMMode",
    "BUN_OPTIONS",
    "OUTER_BOOT_ENV_CONTRACT",
    "OUTER_GATEWAY_HOST",
    "OUTER_GATEWAY_HOST_LIFETIME",
    "OUTER_GATEWAY_PORT",
    "OUTER_GATEWAY_INTERNAL_TOKEN",
    "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
    "OUTER_GATEWAY_SHUTDOWN_TOKEN",
    "OUTER_GATEWAY_FRONT_ENTRANCES",
    "OUTER_GATEWAY_FRONT_TOKEN",
    "OUTER_NETWORK_OPTIONS",
    "OUTER_NETWORK_OPTION_SPOOL",
    "OUTER_GATEWAY_SQLITE_PATH",
    "OUTER_LAUNCH_SOURCE",
    "OUTER_LOG_STREAM_REF",
    "OUTER_GATEWAY_START_FAILURE_FILE",
    "OUTER_PROCESS_NAME",
    "OUTER_RUNTIME_ROOT",
    "OUTER_SECRET_STORE_BACKEND",
    "OUTER_SHARED_DATA_DIR",
    "OUTER_SHARED_STORE_DIR",
    "OUTER_SHARED_WORKSPACES_DIR",
    "OUTER_MARKETPLACE_ROOT",
    "OUTER_DEV_MANAGED_POLICY_PATH",
    "OUTER_MARKETPLACE_CATALOG_URL",
    "OUTER_PLACE_RELEASE_URL",
    "OUTER_PLACE_SIGNING_KEY_SHA256",
    "OUTER_SERVED_WEB_APP_ROOT",
    "OUTER_SERVE_WEB_APP",
    "OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE",
    "OUTER_MANAGED_PROCESS_PARENT_PID",
    "OUTER_CLI_STATE_DIR",
    "OUTER_LOG_DIR",
    "LOG_LEVEL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "NODE_EXTRA_CA_CERTS",
  ],
  runtime_pack_probe: [...platformNames],
  runtime_pack_child: [
    ...RUNTIME_PACK_CHILD_PLUGIN_PLATFORM_NAMES,
    ...RUNTIME_PACK_CHILD_HOST_NAMES,
  ],
} as const

export type HostProcessPurpose = keyof typeof hostEnvironmentNames
const HostProcessPurposeSchema = Schema.Literals(
  Record.keys(hostEnvironmentNames),
)
const HostProcessEnvironmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(HOST_PROCESS_ENVIRONMENT_SCHEMA_VERSION),
  purpose: HostProcessPurposeSchema,
  declaredNames: Schema.optional(Schema.Array(Schema.String)),
  entries: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      value: Schema.String,
      source: Schema.Literals([
        "managed_platform",
        "launch_declaration",
        "host_custody",
      ]),
    }),
  ),
  digest: Schema.String,
})
export type HostProcessEnvironment = Schema.Schema.Type<
  typeof HostProcessEnvironmentSchema
> &
  Brand.Brand<"HostProcessEnvironment">
const validated = Brand.nominal<HostProcessEnvironment>()
const digest = (
  purpose: HostProcessPurpose,
  entries: HostProcessEnvironment["entries"],
  declaredNames: ReadonlyArray<string>,
) =>
  `sha256:${createHash("sha256")
    .update(
      JSON.stringify(
        declaredNames.length === 0
          ? { purpose, entries }
          : { purpose, declaredNames, entries },
      ),
    )
    .digest("hex")}`
const admittedName = (
  purpose: HostProcessPurpose,
  name: string,
  declaredNames: ReadonlyArray<string>,
) =>
  hostEnvironmentNames[purpose].some((admitted) => admitted === name) ||
  (purpose === "runtime_pack_child" &&
    (declaredNames.includes(name) ||
      runtimePackCellEgressEnvironmentName(name)))
const requiresLaunchDeclaration = (
  _purpose: HostProcessPurpose,
  name: string,
) =>
  name.startsWith("OUTER_") ||
  traceSettings.some((setting) => setting === name) ||
  name === "NODE_EXTRA_CA_CERTS" ||
  name === "BUN_OPTIONS"
const custodyName = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(name) &&
  name !== "PATH" &&
  !runtimePackNonCredentialReservedName(name) &&
  !/^OUTER_/iu.test(name)
const declaredNamesValid = (
  purpose: HostProcessPurpose,
  declaredNames: ReadonlyArray<string>,
) =>
  declaredNames.length === 0 ||
  (purpose === "runtime_pack_child" &&
    new Set(declaredNames).size === declaredNames.length &&
    declaredNames.every(
      (name, index) =>
        runtimePackDeclarableEnvironmentName(name) &&
        !runtimePackReservedEnvironmentName(name) &&
        (index === 0 || declaredNames[index - 1]! < name),
    ))

export function makeHostProcessEnvironment(input: {
  readonly purpose: HostProcessPurpose
  readonly managedPlatform?: Readonly<Record<string, string | undefined>>
  readonly launchDeclaration?: Readonly<Record<string, string | undefined>>
  readonly declaredNames?: ReadonlyArray<string>
  readonly hostCustody?: Readonly<Record<string, string | undefined>>
}): Effect.Effect<HostProcessEnvironment, RuntimeExecutableEnvironmentError> {
  return Effect.gen(function* () {
    if (!Object.hasOwn(hostEnvironmentNames, input.purpose)) {
      return yield* Effect.fail(
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "Host process purpose is not admitted.",
        }),
      )
    }
    const declaredNames = [...(input.declaredNames ?? [])].sort()
    if (!declaredNamesValid(input.purpose, declaredNames)) {
      return yield* Effect.fail(
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: `Host process ${input.purpose} does not admit the declared environment names.`,
        }),
      )
    }
    const entries = new Map<string, HostProcessEnvironment["entries"][number]>()
    for (const [source, values] of [
      ["managed_platform", input.managedPlatform ?? {}],
      ["launch_declaration", input.launchDeclaration ?? {}],
      ["host_custody", input.hostCustody ?? {}],
    ] as const) {
      for (const [name, value] of Object.entries(values)) {
        if (value === undefined) continue
        if (
          source === "host_custody"
            ? input.purpose !== "runtime_pack_child" ||
              !custodyName(name) ||
              entries.has(name)
            : !admittedName(input.purpose, name, declaredNames) ||
              (source === "managed_platform" &&
                requiresLaunchDeclaration(input.purpose, name))
        ) {
          if (source === "managed_platform") continue
          return yield* Effect.fail(
            new RuntimeExecutableEnvironmentError({
              code: "invalid_environment",
              message: `Host process ${input.purpose} does not admit environment name ${name}.`,
            }),
          )
        }
        if (typeof value !== "string" || value.includes("\0")) {
          return yield* Effect.fail(
            new RuntimeExecutableEnvironmentError({
              code: "invalid_environment",
              message: "Host process environment value is invalid.",
            }),
          )
        }
        entries.set(name, { name, value, source })
      }
    }
    const ordered = [...entries.values()].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    )
    return validated(
      Object.freeze({
        schemaVersion: HOST_PROCESS_ENVIRONMENT_SCHEMA_VERSION,
        purpose: input.purpose,
        ...(declaredNames.length === 0
          ? {}
          : { declaredNames: Object.freeze(declaredNames) }),
        entries: Object.freeze(ordered.map((entry) => Object.freeze(entry))),
        digest: digest(input.purpose, ordered, declaredNames),
      }),
    )
  })
}

export function projectHostProcessEnvironment(
  input: HostProcessEnvironment,
): Effect.Effect<Record<string, string>, RuntimeExecutableEnvironmentError> {
  return Schema.decodeUnknownEffect(HostProcessEnvironmentSchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.mapError(
      () =>
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "Host process environment projection is malformed.",
        }),
    ),
    Effect.flatMap((projection) => {
      const declaredNames = projection.declaredNames ?? []
      if (
        !declaredNamesValid(projection.purpose, declaredNames) ||
        projection.digest !==
          digest(projection.purpose, projection.entries, declaredNames) ||
        projection.entries.some(
          (entry, index) =>
            (entry.source === "host_custody"
              ? projection.purpose !== "runtime_pack_child" ||
                !custodyName(entry.name)
              : !admittedName(projection.purpose, entry.name, declaredNames)) ||
            (entry.source === "managed_platform" &&
              requiresLaunchDeclaration(projection.purpose, entry.name)) ||
            entry.value.includes("\0") ||
            (index > 0 && projection.entries[index - 1]!.name >= entry.name),
        )
      ) {
        return Effect.fail(
          new RuntimeExecutableEnvironmentError({
            code: "invalid_environment",
            message: "Host process environment projection identity is invalid.",
          }),
        )
      }
      return Effect.succeed(
        Object.fromEntries(
          projection.entries.map((entry) => [entry.name, entry.value]),
        ),
      )
    }),
  )
}

const WitnessProcessEnvironmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    RUNTIME_PACK_WITNESS_ENVIRONMENT_SCHEMA_VERSION,
  ),
  packId: Schema.NonEmptyString,
  witnessId: Schema.NonEmptyString,
  selectedComputerId: Schema.NonEmptyString,
  declaredNames: Schema.Array(Schema.String),
  entries: Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String }),
  ),
  digest: Schema.String,
})
export type WitnessProcessEnvironment = Schema.Schema.Type<
  typeof WitnessProcessEnvironmentSchema
> &
  Brand.Brand<"WitnessProcessEnvironment">
const validatedWitness = Brand.nominal<WitnessProcessEnvironment>()
const witnessReservedNamespaces = {
  nativeLoader: ["LD_", "DYLD_", "LDR_", "GLIBC_"],
  interpreter: [
    "NODE_",
    "BUN_",
    "JSC_",
    "PYTHON",
    "PERL",
    "RUBY",
    "JAVA_",
    "JDK_",
    "_JAVA_",
    "DOTNET_",
    "COMPLUS_",
    "MONO_",
    "PHP_",
  ],
  shell: ["BASH_", "ZSH_"],
  trust: ["OPENSSL_", "SSL_CERT_", "GNUTLS_", "NSS_", "CURL_"],
  toolConfiguration: ["GIT_", "JJ_", "NPM_", "BUNDLE_", "GEM_", "CARGO_"],
  userConfiguration: ["XDG_", "CONDA_"],
} as const
const witnessReservedNames = new Set([
  "NODE",
  "ENV",
  "ZDOTDIR",
  "FPATH",
  "SHELLOPTS",
  "BASHOPTS",
  "IFS",
  "CDPATH",
  "GLOBIGNORE",
  "POSIXLY_CORRECT",
  "GCONV_PATH",
  "LOCPATH",
  "NLSPATH",
  "HOSTALIASES",
  "LOCALDOMAIN",
  "RES_OPTIONS",
  "PHPRC",
  "CLASSPATH",
  "JAVA_TOOL_OPTIONS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "CURL_CA_BUNDLE",
  "SSLKEYLOGFILE",
  "REQUESTS_CA_BUNDLE",
  "VIRTUAL_ENV",
  ...platformNames,
])
const witnessName = (name: string) =>
  /^[A-Z_][A-Z0-9_]*$/u.test(name) &&
  !name.startsWith("OUTER_") &&
  !FORBIDDEN_ENVIRONMENT_NAME.test(name) &&
  !FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES.has(name) &&
  !witnessReservedNames.has(name) &&
  !Object.values(witnessReservedNamespaces).some((prefixes) =>
    prefixes.some((prefix) => name.startsWith(prefix)),
  )
const witnessDigest = (
  input: Omit<
    Schema.Schema.Type<typeof WitnessProcessEnvironmentSchema>,
    "digest"
  >,
) =>
  `sha256:${createHash("sha256")
    .update(
      JSON.stringify({
        schemaVersion: input.schemaVersion,
        packId: input.packId,
        witnessId: input.witnessId,
        selectedComputerId: input.selectedComputerId,
        declaredNames: input.declaredNames,
        entries: input.entries,
      }),
    )
    .digest("hex")}`

export function makeWitnessProcessEnvironment(input: {
  readonly packId: string
  readonly witnessId: string
  readonly selectedComputerId: string
  readonly declaredNames: ReadonlyArray<string>
  readonly values: Readonly<Record<string, string>>
}): Effect.Effect<
  WitnessProcessEnvironment,
  RuntimeExecutableEnvironmentError
> {
  return Effect.gen(function* () {
    const declaredNames = [...input.declaredNames].sort()
    const names = Object.keys(input.values).sort()
    if (
      [input.packId, input.witnessId, input.selectedComputerId].some(
        (identity) =>
          typeof identity !== "string" ||
          identity.length === 0 ||
          identity.includes("\0"),
      ) ||
      declaredNames.some(
        (name, index) =>
          !witnessName(name) || name === declaredNames[index - 1],
      ) ||
      names.length !== declaredNames.length ||
      names.some((name, index) => name !== declaredNames[index])
    ) {
      return yield* Effect.fail(
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message:
            "RuntimePack witness environment identity or declared names are invalid.",
        }),
      )
    }
    const entries = names.map((name) => ({ name, value: input.values[name]! }))
    if (
      entries.some(
        ({ value }) =>
          typeof value !== "string" ||
          value.length === 0 ||
          value.includes("\0"),
      )
    ) {
      return yield* Effect.fail(
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "RuntimePack witness environment values are invalid.",
        }),
      )
    }
    const projection = {
      schemaVersion: RUNTIME_PACK_WITNESS_ENVIRONMENT_SCHEMA_VERSION,
      packId: input.packId,
      witnessId: input.witnessId,
      selectedComputerId: input.selectedComputerId,
      declaredNames: Object.freeze(declaredNames),
      entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    }
    return validatedWitness(
      Object.freeze({ ...projection, digest: witnessDigest(projection) }),
    )
  })
}

export function projectWitnessProcessEnvironment(
  input: WitnessProcessEnvironment,
): Effect.Effect<Record<string, string>, RuntimeExecutableEnvironmentError> {
  return Schema.decodeUnknownEffect(WitnessProcessEnvironmentSchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.mapError(
      () =>
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "RuntimePack witness environment projection is malformed.",
        }),
    ),
    Effect.flatMap((projection) => {
      if (
        projection.digest !== witnessDigest(projection) ||
        [
          projection.packId,
          projection.witnessId,
          projection.selectedComputerId,
        ].some((identity) => identity.includes("\0")) ||
        projection.declaredNames.length !== projection.entries.length ||
        projection.entries.some(
          (entry, index) =>
            !witnessName(entry.name) ||
            entry.name !== projection.declaredNames[index] ||
            entry.value.length === 0 ||
            entry.value.includes("\0") ||
            (index > 0 && projection.entries[index - 1]!.name >= entry.name),
        )
      ) {
        return Effect.fail(
          new RuntimeExecutableEnvironmentError({
            code: "invalid_environment",
            message:
              "RuntimePack witness environment projection identity is invalid.",
          }),
        )
      }
      return Effect.succeed(
        Object.fromEntries(
          projection.entries.map((entry) => [entry.name, entry.value]),
        ),
      )
    }),
  )
}

const ExplicitProcessEnvironmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXPLICIT_PROCESS_ENVIRONMENT_SCHEMA_VERSION),
  purpose: Schema.NonEmptyString,
  entries: Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String }),
  ),
})
export type ExplicitProcessEnvironment = Schema.Schema.Type<
  typeof ExplicitProcessEnvironmentSchema
> &
  Brand.Brand<"ExplicitProcessEnvironment">
const explicit = Brand.nominal<ExplicitProcessEnvironment>()
const explicitName = (name: string) =>
  name.length > 0 && !name.includes("=") && !name.includes("\0")

export function makeExplicitProcessEnvironment(input: {
  readonly purpose: string
  readonly environment: Readonly<Record<string, string | undefined>>
}): Effect.Effect<
  ExplicitProcessEnvironment,
  RuntimeExecutableEnvironmentError
> {
  const entries = Object.entries(input.environment).flatMap(([name, value]) =>
    value === undefined ? [] : [{ name, value }],
  )
  if (
    input.purpose.length === 0 ||
    entries.some(
      (entry) => !explicitName(entry.name) || entry.value.includes("\0"),
    )
  )
    return Effect.fail(
      new RuntimeExecutableEnvironmentError({
        code: "invalid_environment",
        message: `The environment ${input.purpose || "a process"} declares holds a name or value no process can receive.`,
      }),
    )
  return Effect.succeed(
    explicit(
      Object.freeze({
        schemaVersion: EXPLICIT_PROCESS_ENVIRONMENT_SCHEMA_VERSION,
        purpose: input.purpose,
        entries: Object.freeze(
          entries
            .sort((left, right) =>
              left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
            )
            .map((entry) => Object.freeze(entry)),
        ),
      }),
    ),
  )
}

export function projectExplicitProcessEnvironment(
  input: ExplicitProcessEnvironment,
): Effect.Effect<Record<string, string>, RuntimeExecutableEnvironmentError> {
  return Schema.decodeUnknownEffect(ExplicitProcessEnvironmentSchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.mapError(
      () =>
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "An explicit process environment is malformed.",
        }),
    ),
    Effect.flatMap((projection) =>
      projection.entries.every(
        (entry) => explicitName(entry.name) && !entry.value.includes("\0"),
      )
        ? Effect.succeed(
            Object.fromEntries(
              projection.entries.map((entry) => [entry.name, entry.value]),
            ),
          )
        : Effect.fail(
            new RuntimeExecutableEnvironmentError({
              code: "invalid_environment",
              message: "An explicit process environment is malformed.",
            }),
          ),
    ),
  )
}
