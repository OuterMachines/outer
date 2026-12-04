import { Schema } from "effect"
import { RuntimePackAcquisitionPhaseSchema } from "@outer/gate/contracts/runtime-packs"

export const PROVIDER_CREDENTIALS_JSON_FORMAT =
  "provider_credentials_json.v1" as const
export const INTEGRATION_CREDENTIALS_SQLITE_FORMAT =
  "integration_credentials_sqlite.v1" as const

export const PROCESSOR_SETUP_STATUS_SCHEMA_VERSION =
  "processor-setup-status.v1" as const

const LabelSchema = Schema.Trim.check(Schema.isMinLength(1))

const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1))

const ByteCountSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const HomeRelativePathSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.startsWith("~") &&
    !value.includes("\0") &&
    !value.includes("\\") &&
    value.split("/").every((segment) => segment !== ".." && segment !== "")
      ? undefined
      : "Setup file paths are relative paths that stay inside their directory.",
  ),
)

const EnvironmentVariableNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/u),
)

export const ProcessorAccountImportSourceSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
)
export type ProcessorAccountImportSource = Schema.Schema.Type<
  typeof ProcessorAccountImportSourceSchema
>

export const ProcessorSetupFileLocationSchema = Schema.Struct({
  homeDirectory: HomeRelativePathSchema,
  directoryEnvironmentVariable: Schema.optional(EnvironmentVariableNameSchema),
  relativePath: HomeRelativePathSchema,
})
export type ProcessorSetupFileLocation = Schema.Schema.Type<
  typeof ProcessorSetupFileLocationSchema
>

const BundleNameSchema = Schema.String.check(
  Schema.isPattern(/^[^/\\\0]+\.app$/u),
)

export const ProcessorSetupSignInProbeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    location: ProcessorSetupFileLocationSchema,
    method: LabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("keychain"),
    service: LabelSchema,
    account: LabelSchema,
    method: LabelSchema,
  }),
])
export type ProcessorSetupSignInProbe = Schema.Schema.Type<
  typeof ProcessorSetupSignInProbeSchema
>

export const ProcessorSetupCredentialTypeSchema = Schema.Literals([
  "api_key",
  "oauth",
])

const CredentialFieldPathSchema = Schema.Array(IdentifierSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(12),
)
export const ProcessorSetupCredentialFileFormatSchema = Schema.Union([
  Schema.Literal(PROVIDER_CREDENTIALS_JSON_FORMAT),
  Schema.Struct({
    id: IdentifierSchema,
    version: IdentifierSchema,
    entries: Schema.Array(
      Schema.Struct({
        providerId: IdentifierSchema,
        credentialType: ProcessorSetupCredentialTypeSchema,
        key: Schema.optional(CredentialFieldPathSchema),
        access: Schema.optional(CredentialFieldPathSchema),
        refresh: Schema.optional(CredentialFieldPathSchema),
        accountId: Schema.optional(CredentialFieldPathSchema),
        expires: Schema.optional(
          Schema.Union([
            Schema.Struct({
              kind: Schema.Literal("field"),
              path: CredentialFieldPathSchema,
              units: Schema.Literals(["seconds", "milliseconds"]),
            }),
            Schema.Struct({
              kind: Schema.Literal("jwt_expiry"),
              path: CredentialFieldPathSchema,
            }),
          ]),
        ),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  }),
])

export const ProcessorSetupAccountImportSchema = Schema.Struct({
  source: ProcessorAccountImportSourceSchema,
  label: LabelSchema,
  location: ProcessorSetupFileLocationSchema,
  format: ProcessorSetupCredentialFileFormatSchema,
  oauthExpiryRequired: Schema.optional(Schema.Boolean),
  database: Schema.optional(
    Schema.Struct({
      location: ProcessorSetupFileLocationSchema,
      format: Schema.Literal(INTEGRATION_CREDENTIALS_SQLITE_FORMAT),
      additionalToFile: Schema.optional(Schema.Literal(true)),
    }),
  ),
  keychain: Schema.optional(Schema.Struct({ service: LabelSchema })),
  accountIdentity: Schema.optional(
    Schema.Struct({
      location: ProcessorSetupFileLocationSchema,
      path: CredentialFieldPathSchema,
    }),
  ),
  credentialTypes: Schema.Record(
    IdentifierSchema,
    ProcessorSetupCredentialTypeSchema,
  ),
  excludedOAuthProviderIds: Schema.Array(IdentifierSchema),
  providerMappings: Schema.optional(
    Schema.Array(
      Schema.Struct({
        sourceProviderId: IdentifierSchema,
        sourceMethodIds: Schema.optional(Schema.Array(IdentifierSchema)),
        credentialType: ProcessorSetupCredentialTypeSchema,
        providerId: IdentifierSchema,
        accountProviderId: IdentifierSchema,
        methodId: IdentifierSchema,
      }),
    ),
  ),
}).check(
  Schema.makeFilter((value) =>
    value.database?.additionalToFile &&
    value.format !== PROVIDER_CREDENTIALS_JSON_FORMAT
      ? "Additional account databases require provider credential files."
      : undefined,
  ),
)
export type ProcessorSetupAccountImport = Schema.Schema.Type<
  typeof ProcessorSetupAccountImportSchema
>

export const ProcessorSetupPresenceProbeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("executable"),
    name: Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("application"),
    bundleName: BundleNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    location: ProcessorSetupFileLocationSchema,
  }),
])
export type ProcessorSetupPresenceProbe = Schema.Schema.Type<
  typeof ProcessorSetupPresenceProbeSchema
>

export const ProcessorHarnessOptionIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/u),
)

export const ProcessorHarnessOptionSchema = Schema.Struct({
  id: ProcessorHarnessOptionIdSchema,
  label: LabelSchema,
  description: LabelSchema,
  signIn: Schema.optional(IdentifierSchema),
  defaultOn: Schema.optional(Schema.Boolean),
}).annotate({
  identifier: "ProcessorHarnessOption",
  description:
    "A setting a harness offers for its entry in an agent. An agent that never set it has it on when `defaultOn` is true and off otherwise; an agent's saved true or false wins. `signIn` names the sign-in provider the option needs: it is in effect only when the agent's entry runs on that sign-in, for every Task that runs as that agent, a Space member's included.",
})
export type ProcessorHarnessOption = Schema.Schema.Type<
  typeof ProcessorHarnessOptionSchema
>

export function harnessOptionOn(
  option: Pick<ProcessorHarnessOption, "id" | "defaultOn">,
  saved: Readonly<Record<string, boolean>> | undefined,
) {
  return saved?.[option.id] ?? option.defaultOn === true
}

export const ProcessorSetupDeclarationSchema = Schema.Struct({
  presence: Schema.optional(Schema.Array(ProcessorSetupPresenceProbeSchema)),
  signIn: Schema.optional(ProcessorSetupSignInProbeSchema),
  accountImport: Schema.optional(ProcessorSetupAccountImportSchema),
  options: Schema.optional(
    Schema.Array(ProcessorHarnessOptionSchema).check(
      Schema.makeFilter((options) =>
        new Set(options.map((option) => option.id)).size === options.length
          ? undefined
          : "A harness declares each option once.",
      ),
    ),
  ),
})
export type ProcessorSetupDeclaration = Schema.Schema.Type<
  typeof ProcessorSetupDeclarationSchema
>

export const ProcessorSetupRunnableStateSchema = Schema.Literals([
  "ready",
  "acquiring",
  "needs_install",
  "unavailable",
  "unchecked",
])

export const ProcessorSetupSignInStateSchema = Schema.Literals([
  "signed_in",
  "signed_out",
  "accounts_found",
  "unchecked",
])

export const ProcessorSetupSignInViaSchema = Schema.Literals([
  "custody",
  "ambient",
])
export type ProcessorSetupSignInVia = Schema.Schema.Type<
  typeof ProcessorSetupSignInViaSchema
>

export const ProcessorSetupConnectionSchema = Schema.Struct({
  providerId: IdentifierSchema,
  providerName: LabelSchema,
  method: Schema.Literals(["token", "device_code", "api_key"]),
  label: LabelSchema,
  instructions: Schema.NullOr(LabelSchema),
})
export type ProcessorSetupConnection = Schema.Schema.Type<
  typeof ProcessorSetupConnectionSchema
>

export const ProcessorSetupEntrySchema = Schema.Struct({
  pluginId: IdentifierSchema,
  processorId: Schema.NullOr(IdentifierSchema),
  displayName: LabelSchema,
  description: Schema.NullOr(Schema.String),
  source: Schema.Literals(["product", "marketplace"]),
  default: Schema.Boolean,
  installed: Schema.Boolean,
  enabled: Schema.Boolean,
  marketplace: Schema.NullOr(
    Schema.Struct({ repoId: IdentifierSchema, bundleId: IdentifierSchema }),
  ),
  runnable: Schema.Struct({
    state: ProcessorSetupRunnableStateSchema,
    via: Schema.NullOr(Schema.Literals(["local", "managed", "built_in"])),
    version: Schema.NullOr(LabelSchema),
    summary: Schema.NullOr(LabelSchema),
    download: Schema.optional(
      Schema.Struct({
        packId: IdentifierSchema,
        entrypoint: IdentifierSchema,
        phase: RuntimePackAcquisitionPhaseSchema,
        receivedBytes: ByteCountSchema,
        expectedBytes: Schema.NullOr(ByteCountSchema),
      }),
    ).annotate({
      description:
        "The download of the harness's runtime pack on this computer: while the state is acquiring, how far it has come, with expectedBytes null while its size is unknown; while the state is unavailable because that download failed, phase failed with the bytes it reached, and summary says why. Retry with runtimePacks.action acquire for this packId and entrypoint.",
    }),
  }),
  onThisComputer: Schema.optional(
    Schema.Struct({
      installed: Schema.NullOr(Schema.Boolean),
      signedIn: Schema.optional(Schema.Boolean),
    }),
  ),
  signIn: Schema.Struct({
    state: ProcessorSetupSignInStateSchema,
    via: Schema.NullOr(ProcessorSetupSignInViaSchema),
    method: Schema.NullOr(LabelSchema),
    connectedProviderIds: Schema.Array(IdentifierSchema),
    accountImport: Schema.NullOr(
      Schema.Struct({
        source: ProcessorAccountImportSourceSchema,
        label: LabelSchema,
        providerIds: Schema.Array(IdentifierSchema),
        imported: Schema.optional(Schema.Boolean),
      }),
    ),
    connections: Schema.Array(ProcessorSetupConnectionSchema),
  }),
  options: Schema.Array(ProcessorHarnessOptionSchema),
})
export type ProcessorSetupEntry = Schema.Schema.Type<
  typeof ProcessorSetupEntrySchema
>

export const SetupPermissionSchema = Schema.Literals([
  "accessibility",
  "screen_recording",
])
export type SetupPermission = Schema.Schema.Type<typeof SetupPermissionSchema>

const SetupApplicationSchema = Schema.Struct({
  bundleIdentifier: IdentifierSchema,
  displayName: LabelSchema,
})

export const SetupPermissionsDeclarationSchema = Schema.Struct({
  application: SetupApplicationSchema,
  permissions: Schema.Array(SetupPermissionSchema),
  probe: Schema.Struct({
    tool: IdentifierSchema,
    arguments: Schema.Record(Schema.String, Schema.Json),
  }),
  grant: Schema.optional(
    Schema.Struct({
      tool: IdentifierSchema,
      arguments: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
})
export type SetupPermissionsDeclaration = Schema.Schema.Type<
  typeof SetupPermissionsDeclarationSchema
>

export const SetupPermissionsEntrySchema = Schema.Struct({
  pluginId: IdentifierSchema,
  serverId: IdentifierSchema,
  application: SetupApplicationSchema,
  permissions: Schema.Array(
    Schema.Struct({
      permission: SetupPermissionSchema,
      state: Schema.Literals(["granted", "missing", "unchecked"]),
    }),
  ),
  grantable: Schema.optional(Schema.Boolean),
})
export type SetupPermissionsEntry = Schema.Schema.Type<
  typeof SetupPermissionsEntrySchema
>

export const SetupPermissionsListSchema = Schema.Struct({
  permissions: Schema.Array(SetupPermissionsEntrySchema),
})
export type SetupPermissionsList = Schema.Schema.Type<
  typeof SetupPermissionsListSchema
>

export const SetupPermissionsGrantCommandSchema = Schema.Struct({
  pluginId: IdentifierSchema,
  serverId: IdentifierSchema,
})
export type SetupPermissionsGrantCommand = Schema.Schema.Type<
  typeof SetupPermissionsGrantCommandSchema
>

export const ProcessorSetupStatusSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROCESSOR_SETUP_STATUS_SCHEMA_VERSION),
  host: Schema.Literals(["local", "hosted"]),
  processors: Schema.Array(ProcessorSetupEntrySchema),
  permissions: Schema.optional(Schema.Array(SetupPermissionsEntrySchema)),
})
export type ProcessorSetupStatus = Schema.Schema.Type<
  typeof ProcessorSetupStatusSchema
>

export const ProcessorSetupImportCommandSchema = Schema.Struct({
  source: ProcessorAccountImportSourceSchema,
})
export type ProcessorSetupImportCommand = Schema.Schema.Type<
  typeof ProcessorSetupImportCommandSchema
>

export const ProcessorSetupImportSkipReasonSchema = Schema.Literals([
  "already_connected",
  "dynamic_value",
  "excluded_oauth",
  "malformed",
  "unsupported_method",
  "unsupported_provider",
])
export type ProcessorSetupImportSkipReason = Schema.Schema.Type<
  typeof ProcessorSetupImportSkipReasonSchema
>

export const ProcessorSetupImportResultSchema = Schema.Struct({
  source: ProcessorAccountImportSourceSchema,
  importedProviderIds: Schema.Array(IdentifierSchema),
  skipped: Schema.Array(
    Schema.Struct({
      providerId: IdentifierSchema,
      reason: ProcessorSetupImportSkipReasonSchema,
    }),
  ),
  status: ProcessorSetupStatusSchema,
})
export type ProcessorSetupImportResult = Schema.Schema.Type<
  typeof ProcessorSetupImportResultSchema
>
