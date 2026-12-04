import type { ProcessorSetupAccountImport } from "@outer/gate/contracts/processor-setup"
import { Context, Data, Effect, Layer, Option } from "effect"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  mergeProviderCredentialSources,
  planProcessorAccountImport,
} from "#outer/processor-setup/account-import"
import {
  AccountSourceUnreadableError,
  ProcessorSetupProbes,
} from "#outer/processor-setup/processor-setup-probes"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"

export class ImportedLoginSourceMissingError extends Data.TaggedError(
  "ImportedLoginSourceMissingError",
)<{
  readonly importSource: string
  readonly providerId: string
}> {}

type ImportedLoginSourcesApi = {
  readonly reread: (input: {
    readonly personId: string
    readonly importSource: string
    readonly providerId: string
    readonly credentialType: "api_key" | "oauth"
  }) => Effect.Effect<
    GatewayProviderAuthCredential,
    ImportedLoginSourceMissingError | AccountSourceUnreadableError
  >
}

export class ImportedLoginSources extends Context.Service<
  ImportedLoginSources,
  ImportedLoginSourcesApi
>()("@outer/distro/ImportedLoginSources") {}

export function readAccountImportSource(
  declaration: ProcessorSetupAccountImport,
) {
  return Effect.gen(function* () {
    const probes = yield* ProcessorSetupProbes
    const database =
      declaration.database === undefined
        ? Option.none<string>()
        : yield* probes.readAccountDatabase(declaration.database.location)
    if (declaration.database?.additionalToFile)
      return yield* readAdditionalAccountFile(declaration, database)
    if (Option.isSome(database)) return database
    const keychain =
      declaration.keychain === undefined
        ? Option.none<string>()
        : yield* probes.readAccountKeychain(declaration.keychain.service)
    if (Option.isSome(keychain)) return keychain
    return yield* probes.readAccountFile(declaration.location)
  })
}

export function readAdditionalAccountFile(
  declaration: ProcessorSetupAccountImport,
  database: Option.Option<string>,
) {
  return Effect.gen(function* () {
    const probes = yield* ProcessorSetupProbes
    const file = yield* probes.readAccountFile(declaration.location)
    const sources = [...Option.toArray(database), ...Option.toArray(file)]
    return sources.length === 0
      ? Option.none<string>()
      : Option.some(mergeProviderCredentialSources(sources))
  })
}

export function readAccountIdentitySource(
  declaration: ProcessorSetupAccountImport,
) {
  return Effect.gen(function* () {
    if (declaration.accountIdentity === undefined) return Option.none<string>()
    const probes = yield* ProcessorSetupProbes
    return yield* probes.readAccountFile(declaration.accountIdentity.location, {
      maxBytes: null,
    })
  })
}

export function importSourceDeclared(personId: string, importSource: string) {
  return importDeclaration(personId, importSource).pipe(
    Effect.map(Option.isSome),
  )
}

function importDeclaration(personId: string, importSource: string) {
  return listActiveGatewayPluginRuntimeSourcesForUser(personId).pipe(
    Effect.map((sources) =>
      Option.fromNullishOr(
        sources
          .flatMap((source) => setupProcessorCapabilities(source.providers))
          .map((capability) => capability.setup?.accountImport)
          .find((declaration) => declaration?.source === importSource),
      ),
    ),
    Effect.mapError(
      () =>
        new AccountSourceUnreadableError({
          source: importSource,
          message: `The plugins that declare the ${importSource} sign-in could not be read.`,
        }),
    ),
  )
}

function rereadImportedLogin(
  input: Parameters<ImportedLoginSourcesApi["reread"]>[0],
) {
  return Effect.gen(function* () {
    const missing = new ImportedLoginSourceMissingError({
      importSource: input.importSource,
      providerId: input.providerId,
    })
    const declaration = yield* importDeclaration(
      input.personId,
      input.importSource,
    )
    if (Option.isNone(declaration)) return yield* missing
    const fileText = yield* readAccountImportSource(declaration.value)
    if (Option.isNone(fileText)) return yield* missing
    const accountText = yield* readAccountIdentitySource(declaration.value)
    const entry = planProcessorAccountImport({
      declaration: declaration.value,
      fileText: fileText.value,
      accountText: Option.getOrUndefined(accountText),
      providers: [
        {
          id: input.providerId,
          connected: true,
          methods: [{ type: input.credentialType }],
        },
      ],
    }).imports.find(
      (candidate) =>
        candidate.providerId === input.providerId &&
        candidate.credentialType === input.credentialType,
    )
    if (entry === undefined) return yield* missing
    const credential: GatewayProviderAuthCredential =
      entry.credentialType === "api_key"
        ? { type: "api_key", key: entry.apiKey }
        : { type: "oauth", ...entry.credentials }
    return credential
  })
}

export const importedLoginSourcesLayer = Layer.effect(
  ImportedLoginSources,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof rereadImportedLogin>>
      >()
    return ImportedLoginSources.of({
      reread: (input) =>
        rereadImportedLogin(input).pipe(Effect.provideContext(context)),
    })
  }),
)
