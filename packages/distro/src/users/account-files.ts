import {
  ACCOUNT_MCP_SERVERS_PATH,
  ACCOUNT_SETTINGS_PATH,
  AccountMcpServersSchema,
  type AccountMcpServers,
  type AccountSettings,
  AccountSettingsSchema,
  isAccountAuthorityPath,
} from "@outer/gate/contracts/account-settings"
import {
  decodeSpaceRules,
  SPACE_RULES_PATH,
} from "@outer/gate/contracts/space-rules"
import { Context, Data, Effect, Schema } from "effect"

export class AccountSettingsError extends Data.TaggedError(
  "AccountSettingsError",
)<{
  readonly code:
    | "not_found"
    | "not_authorized"
    | "invalid"
    | "base_changed"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export type AccountSettingsReaderApi = {
  readonly settingsFor: (
    personId: string,
  ) => Effect.Effect<AccountSettings | null, AccountSettingsError>
}

export class AccountSettingsReader extends Context.Service<
  AccountSettingsReader,
  AccountSettingsReaderApi
>()("@outer/distro/AccountSettingsReader") {}

export type AccountFile<A> = {
  readonly path: string
  readonly empty: A
  readonly decode: (content: string) => Effect.Effect<A, string>
}

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)
const decodeSettings = Schema.decodeUnknownEffect(AccountSettingsSchema, {
  onExcessProperty: "preserve",
})
const decodeMcpServers = Schema.decodeUnknownEffect(AccountMcpServersSchema, {
  onExcessProperty: "preserve",
})

export const accountSettingsFile: AccountFile<AccountSettings> = {
  path: ACCOUNT_SETTINGS_PATH,
  empty: {},
  decode: (content) =>
    decodeJson(content).pipe(
      Effect.flatMap(decodeSettings),
      Effect.mapError((cause) => cause.message),
    ),
}

export const accountMcpServersFile: AccountFile<AccountMcpServers> = {
  path: ACCOUNT_MCP_SERVERS_PATH,
  empty: { mcpServers: {} },
  decode: (content) =>
    decodeJson(content).pipe(
      Effect.flatMap(decodeMcpServers),
      Effect.mapError((cause) => cause.message),
    ),
}

export const accountFiles: ReadonlyArray<AccountFile<unknown>> = [
  accountSettingsFile,
  accountMcpServersFile,
]

export function accountFileRefusal(input: {
  readonly path: string
  readonly content: string | null
}): Effect.Effect<string | undefined> {
  if (isAccountAuthorityPath(input.path))
    return Effect.succeed(
      `${input.path} is generated from the signed records and is never stored; removing a line from it asks for that change instead.`,
    )
  if (input.path === SPACE_RULES_PATH)
    return input.content === null
      ? Effect.succeed("The account Space always keeps its space.json.")
      : decodeSpaceRules(input.content).pipe(
          Effect.as(undefined),
          Effect.catch((cause) => Effect.succeed(cause.message)),
        )
  const known = accountFiles.find((file) => file.path === input.path)
  if (known === undefined || input.content === null)
    return Effect.succeed(undefined)
  return known.decode(input.content).pipe(
    Effect.as(undefined),
    Effect.catch((message) => Effect.succeed(message)),
  )
}

export function accountFileDiagnostics(
  files: ReadonlyArray<{
    readonly path: string
    readonly content: string | null
  }>,
) {
  return Effect.forEach(files, (file) =>
    accountFileRefusal(file).pipe(
      Effect.map((message) =>
        message === undefined
          ? []
          : [
              {
                severity: "error" as const,
                code: "account_settings.invalid",
                message: `${file.path}: ${message}`,
                path: file.path,
              },
            ],
      ),
    ),
  ).pipe(Effect.map((found) => found.flat()))
}
