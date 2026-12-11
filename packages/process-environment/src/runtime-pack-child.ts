import { Effect, Schema } from "effect"
import {
  FORBIDDEN_ENVIRONMENT_NAME,
  FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES,
  RuntimeExecutableEnvironmentError,
} from "#process-environment/environment-policy"

export const RUNTIME_PACK_CHILD_PLUGIN_PLATFORM_NAMES = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "SHELL",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "OUTER_PROCESS_TITLE",
] as const

export const RUNTIME_PACK_CHILD_HOST_NAMES = [
  "PATH",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "OUTER_RUNTIME_PACK_RESOLUTION_SET_FINGERPRINT",
  "OUTER_RUNTIME_PACK_ID",
  "OUTER_RUNTIME_PACK_ENTRYPOINT",
  "OUTER_API_CLIENT",
  "OUTER_API_PROCESS_CONTEXT",
  "OUTER_CLIENT_CONFIG",
] as const

export const RUNTIME_PACK_CHILD_CELL_EGRESS_NAMES = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
  "no_proxy",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "NODE_EXTRA_CA_CERTS",
  "GIT_TERMINAL_PROMPT",
  "GH_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GH_HOST",
  "GIT_CONFIG_COUNT",
] as const
const cellEgressNames: ReadonlySet<string> = new Set(
  RUNTIME_PACK_CHILD_CELL_EGRESS_NAMES,
)
const cellEgressGitConfigEntryName = /^GIT_CONFIG_(?:KEY|VALUE)_\d{1,3}$/u

export function runtimePackCellEgressEnvironmentName(name: string) {
  return cellEgressNames.has(name) || cellEgressGitConfigEntryName.test(name)
}

const pluginPlatformNames: ReadonlySet<string> = new Set(
  RUNTIME_PACK_CHILD_PLUGIN_PLATFORM_NAMES,
)
const hostNames: ReadonlySet<string> = new Set(RUNTIME_PACK_CHILD_HOST_NAMES)

const reservedExactNames: ReadonlySet<string> = new Set([
  "PATH",
  "GIT_CONFIG",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_SSL_CAINFO",
  "GIT_SSL_CAPATH",
  "GIT_SSL_CERT",
  "GIT_SSL_KEY",
  "GIT_SSL_NO_VERIFY",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
  "GIT_EXEC_PATH",
  "GIT_PROXY_COMMAND",
  "GIT_TEMPLATE_DIR",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_EXTERNAL_DIFF",
  "GIT_EDITOR",
  "GIT_PAGER",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "SSH_ASKPASS",
  "SSH_AUTH_SOCK",
  "JJ_CONFIG",
  "JJ_CONFIG_TOML",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "SSLKEYLOGFILE",
  "OPENSSL_CONF",
  "OPENSSL_ENGINES",
  "OPENSSL_MODULES",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "PYTHONHOME",
  "RUBYOPT",
  "RUBYLIB",
  "PERL5OPT",
  "PERL5LIB",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "CLASSPATH",
  "DOTNET_STARTUP_HOOKS",
  "PHPRC",
  "PHP_INI_SCAN_DIR",
  "BASHOPTS",
  "SHELLOPTS",
  "PROMPT_COMMAND",
  "PS4",
  "GCONV_PATH",
  "LOCPATH",
  "NLSPATH",
  "HOSTALIASES",
  "LOCALDOMAIN",
  "RES_OPTIONS",
  "IFS",
  "CDPATH",
  "ENV",
  "BASH_ENV",
  "ZDOTDIR",
  "FPATH",
])
const reservedNamePatterns = [
  /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/iu,
  /^(?:LD_|DYLD_|LDR_|GLIBC_)/iu,
  /^(?:NODE_|BUN_|JSC_)/iu,
  /^(?:OPENSSL_|PYTHON|RUBY|PERL|JAVA_|_JAVA_|JDK_|DOTNET_|PHP|BASH_|ZSH_|NPM_CONFIG_|CARGO_|BUNDLE_|GEM_|CURL_|GNUTLS_|NSS_)/iu,
  /^AWS_/iu,
  /^OUTER_(?!PROCESS_TITLE$)/iu,
] as const
const credentialWordNamePattern =
  /(?:^|_)(?:API_?KEY|APIKEY|ACCESS_KEY|SESSION_KEY|PRIVATE_KEY|PASSWD|PASSPHRASE|CREDENTIALS)(?:_|$)/iu
const urlCarryingNamePattern = /_URL(?:_OVERRIDE)?$/iu
const environmentNameSyntax = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u
const loopbackHostnames: ReadonlySet<string> = new Set(["localhost", "[::1]"])

function credentialWordEnvironmentName(name: string) {
  return (
    FORBIDDEN_ENVIRONMENT_NAME.test(name) ||
    credentialWordNamePattern.test(name)
  )
}

export function runtimePackNonCredentialReservedName(name: string) {
  const upper = name.toUpperCase()
  return (
    reservedExactNames.has(upper) ||
    FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES.has(upper) ||
    reservedNamePatterns.some((pattern) => pattern.test(upper))
  )
}

export function runtimePackUrlEnvironmentName(name: string) {
  return urlCarryingNamePattern.test(name)
}

export function runtimePackLoopbackUrlEnvironmentName(name: string) {
  return (
    runtimePackUrlEnvironmentName(name) && credentialWordEnvironmentName(name)
  )
}

export function runtimePackLoopbackUrlValue(value: string) {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username.length === 0 &&
    url.password.length === 0 &&
    (loopbackHostnames.has(url.hostname) ||
      /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u.test(url.hostname))
  )
}

export function runtimePackReservedEnvironmentName(name: string) {
  return (
    runtimePackNonCredentialReservedName(name) ||
    (credentialWordEnvironmentName(name) &&
      !runtimePackUrlEnvironmentName(name))
  )
}

export function runtimePackPluginPlatformEnvironmentName(name: string) {
  return pluginPlatformNames.has(name)
}

export function runtimePackHostEnvironmentName(name: string) {
  return hostNames.has(name)
}

export function runtimePackDeclarableEnvironmentName(name: string) {
  return (
    environmentNameSyntax.test(name) &&
    !pluginPlatformNames.has(name) &&
    !hostNames.has(name) &&
    !runtimePackReservedEnvironmentName(name)
  )
}

const DeclaredNamesSchema = Schema.Array(
  Schema.String.check(
    Schema.makeFilter(
      (name) =>
        runtimePackDeclarableEnvironmentName(name)
          ? undefined
          : "Runtime-pack child environment names must be declarable, non-platform, non-credential names.",
      { identifier: "RuntimePackDeclarableEnvironmentName" },
    ),
  ),
).check(
  Schema.isMaxLength(64),
  Schema.makeFilter(
    (names) =>
      new Set(names).size === names.length
        ? undefined
        : "Runtime-pack child environment names must be unique.",
    { identifier: "UniqueRuntimePackDeclaredEnvironmentNames" },
  ),
)
const FixedEntriesSchema = Schema.Record(
  Schema.String,
  Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.makeFilter(
      (value) =>
        value.includes("\0")
          ? "Runtime-pack fixed environment values cannot contain NUL."
          : undefined,
      { identifier: "RuntimePackFixedEnvironmentValue" },
    ),
  ),
).check(
  Schema.makeFilter(
    (entries) => {
      const names = Object.keys(entries)
      if (names.length > 32)
        return "Runtime-pack fixed environment admits at most 32 entries."
      return names.every(runtimePackDeclarableEnvironmentName)
        ? undefined
        : "Runtime-pack fixed environment names must be declarable, non-platform, non-credential names."
    },
    { identifier: "BoundedRuntimePackFixedEnvironment" },
  ),
  Schema.makeFilter(
    (entries) =>
      Object.entries(entries).every(
        ([name, value]) =>
          !runtimePackLoopbackUrlEnvironmentName(name) ||
          runtimePackLoopbackUrlValue(value),
      )
        ? undefined
        : "Runtime-pack fixed URL environment names that carry a credential-shaped word must hold an http(s) loopback URL.",
    { identifier: "LoopbackRuntimePackFixedUrlEnvironment" },
  ),
)

export const RuntimePackChildEnvironmentDeclarationSchema = Schema.Struct({
  harness: Schema.optional(Schema.Literal(true)),
  homeIsolation: Schema.optional(
    Schema.Struct({
      names: Schema.Array(
        Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/u)),
      ).check(Schema.isMaxLength(32)),
      privateDirectories: Schema.Array(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+$/u)),
      ).check(Schema.isMaxLength(32)),
    }),
  ),
  credentialPlaceholders: Schema.optional(
    Schema.Array(
      Schema.String.check(
        Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/u),
        Schema.makeFilter((name) =>
          /(?:KEY|TOKEN|SECRET|CREDENTIAL|AUTH)/u.test(name) &&
          !runtimePackNonCredentialReservedName(name)
            ? undefined
            : "Credential placeholders require a credential environment name.",
        ),
      ),
    ).check(Schema.isMaxLength(32)),
  ),
  names: Schema.optional(DeclaredNamesSchema),
  fixed: Schema.optional(FixedEntriesSchema),
}).check(
  Schema.makeFilter(
    (declaration) =>
      (declaration.names ?? []).some((name) =>
        Object.hasOwn(declaration.fixed ?? {}, name),
      )
        ? "A runtime-pack child environment name is either plugin-settable or manifest-fixed, never both."
        : undefined,
    { identifier: "DisjointRuntimePackChildEnvironmentDeclaration" },
  ),
)
export type RuntimePackChildEnvironmentDeclaration = Schema.Schema.Type<
  typeof RuntimePackChildEnvironmentDeclarationSchema
>

export const decodeRuntimePackChildEnvironmentDeclaration =
  Schema.decodeUnknownEffect(RuntimePackChildEnvironmentDeclarationSchema, {
    onExcessProperty: "error",
  })

export const RUNTIME_PACK_CHILD_CREDENTIAL_PLACEHOLDER =
  "outer-model-transport-credential.v1" as const

export const RuntimePackChildPlaceholderSlotsSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/u)),
  Schema.Literal(RUNTIME_PACK_CHILD_CREDENTIAL_PLACEHOLDER),
)
export type RuntimePackChildPlaceholderSlots = Schema.Schema.Type<
  typeof RuntimePackChildPlaceholderSlotsSchema
>

export const decodeRuntimePackChildPlaceholderSlots =
  Schema.decodeUnknownEffect(RuntimePackChildPlaceholderSlotsSchema)

export type RuntimePackChildEnvironmentAdmission = {
  readonly launchDeclaration: Readonly<Record<string, string>>
  readonly declaredNames: ReadonlyArray<string>
  readonly hostCustody: Readonly<Record<string, string>>
  readonly sensitiveNames: ReadonlyArray<string>
}

function invalid(message: string) {
  return new RuntimeExecutableEnvironmentError({
    code: "invalid_environment",
    message,
  })
}

export function admitRuntimePackChildEnvironment(input: {
  readonly packId: string
  readonly entrypoint: string
  readonly declaration: RuntimePackChildEnvironmentDeclaration | undefined
  readonly pluginEnvironment: Readonly<Record<string, string>>
  readonly managedEnvironment?: Readonly<Record<string, string>>
  readonly hostEnvironment: Readonly<Record<string, string>>
  readonly custodyEnvironment: Readonly<Record<string, string>>
  readonly generatedSecrets: Readonly<Record<string, string>>
  readonly placeholderSlots?: Readonly<Record<string, string>>
  readonly cellEgressEnvironment?: Readonly<Record<string, string>>
}): Effect.Effect<
  RuntimePackChildEnvironmentAdmission,
  RuntimeExecutableEnvironmentError
> {
  return Effect.gen(function* () {
    const pluginEnvironment = {
      ...input.pluginEnvironment,
      ...input.managedEnvironment,
    }
    const declaredNames = new Set([
      ...(input.declaration?.names ?? []),
      ...Object.keys(input.managedEnvironment ?? {}),
    ])
    const fixed = input.declaration?.fixed ?? {}
    const hostNamesInUse = new Set(Object.keys(input.hostEnvironment))
    const custodyNames = new Set(Object.keys(input.custodyEnvironment))
    const generatedNames = new Set(Object.keys(input.generatedSecrets))
    const placeholderSlots = yield* decodeRuntimePackChildPlaceholderSlots(
      input.placeholderSlots ?? {},
    ).pipe(
      Effect.mapError(() =>
        invalid(
          `Runtime-pack child ${input.packId}:${input.entrypoint} refuses a placeholder slot that is not an exact fixed model-transport placeholder.`,
        ),
      ),
    )
    const placeholderNames = new Set(Object.keys(placeholderSlots))
    const admittedPlaceholders = new Set(
      input.declaration?.credentialPlaceholders ?? [],
    )
    for (const name of placeholderNames) {
      if (!admittedPlaceholders.has(name))
        return yield* invalid(
          `Runtime-pack child ${input.packId}:${input.entrypoint} did not declare credential placeholder ${name}.`,
        )
    }
    for (const name of hostNamesInUse) {
      if (!hostNames.has(name)) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack host realization set undeclared environment name ${name}.`,
          ),
        )
      }
    }
    for (const [name, value] of Object.entries(pluginEnvironment)) {
      if (!environmentNameSyntax.test(name) || value.includes("\0")) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} received a malformed environment entry.`,
          ),
        )
      }
      if (runtimePackReservedEnvironmentName(name)) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} refuses plugin-supplied credential or trust-bearing environment name ${name}.`,
          ),
        )
      }
      if (
        runtimePackLoopbackUrlEnvironmentName(name) &&
        !runtimePackLoopbackUrlValue(value)
      ) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} refuses ${name}: a URL name carrying a credential-shaped word must hold an http(s) loopback URL.`,
          ),
        )
      }
      if (
        hostNamesInUse.has(name) ||
        custodyNames.has(name) ||
        generatedNames.has(name) ||
        placeholderNames.has(name) ||
        Object.hasOwn(fixed, name)
      ) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} refuses plugin-supplied value for host-owned environment name ${name}.`,
          ),
        )
      }
      if (!pluginPlatformNames.has(name) && !declaredNames.has(name)) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} refuses undeclared environment name ${name}.`,
          ),
        )
      }
    }
    for (const name of [...custodyNames, ...generatedNames]) {
      if (
        !environmentNameSyntax.test(name) ||
        runtimePackNonCredentialReservedName(name) ||
        name === "PATH" ||
        hostNamesInUse.has(name)
      ) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack host custody cannot inject environment name ${name}.`,
          ),
        )
      }
    }
    for (const name of custodyNames) {
      if (generatedNames.has(name)) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack host custody and generated secrets both name ${name}.`,
          ),
        )
      }
    }
    for (const name of placeholderNames) {
      if (
        custodyNames.has(name) ||
        generatedNames.has(name) ||
        hostNamesInUse.has(name) ||
        Object.hasOwn(fixed, name)
      ) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack placeholder slot ${name} collides with a host-owned environment value.`,
          ),
        )
      }
    }
    for (const name of generatedNames) {
      if (!FORBIDDEN_ENVIRONMENT_NAME.test(name)) {
        return yield* Effect.fail(
          invalid(
            `Runtime-pack generated secret name ${name} must be a credential-class name.`,
          ),
        )
      }
    }
    const cellEgressEnvironment = input.cellEgressEnvironment ?? {}
    for (const [name, value] of Object.entries(cellEgressEnvironment)) {
      if (!runtimePackCellEgressEnvironmentName(name) || value.includes("\0"))
        return yield* Effect.fail(
          invalid(
            `Runtime-pack child ${input.packId}:${input.entrypoint} refuses cell egress environment name ${name}.`,
          ),
        )
      if (
        Object.hasOwn(pluginEnvironment, name) ||
        Object.hasOwn(fixed, name) ||
        hostNamesInUse.has(name) ||
        custodyNames.has(name) ||
        generatedNames.has(name) ||
        placeholderNames.has(name)
      )
        return yield* Effect.fail(
          invalid(
            `Runtime-pack cell egress environment ${name} collides with another environment source.`,
          ),
        )
    }
    const launchDeclaration = {
      ...pluginEnvironment,
      ...fixed,
      ...input.hostEnvironment,
      ...cellEgressEnvironment,
    }
    const hostCustody = {
      ...placeholderSlots,
      ...input.custodyEnvironment,
      ...input.generatedSecrets,
    }
    return {
      launchDeclaration,
      declaredNames: [...declaredNames, ...Object.keys(fixed)].sort(),
      hostCustody,
      sensitiveNames: Object.keys(hostCustody).sort(),
    }
  })
}
