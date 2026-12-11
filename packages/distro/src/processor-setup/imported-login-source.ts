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

const ACCOUNT_IDENTITY_MAX_BYTES = 16 * 1024 * 1024

export function readAccountIdentitySource(
  declaration: ProcessorSetupAccountImport,
) {
  return Effect.gen(function* () {
    if (declaration.accountIdentity === undefined) return Option.none<string>()
    const probes = yield* ProcessorSetupProbes
    return yield* probes.readAccountFile(declaration.accountIdentity.location, {
      maxBytes: ACCOUNT_IDENTITY_MAX_BYTES,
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
    Effect.map((sources) => {
      const ordered = [...sources].sort((left, right) => {
        const leftProduct = left.trustClass === "product" ? 0 : 1
        const rightProduct = right.trustClass === "product" ? 0 : 1
        if (leftProduct !== rightProduct) return leftProduct - rightProduct
        return left.pluginId.localeCompare(right.pluginId)
      })
      const claimed = new Map<string, ProcessorSetupAccountImport>()
      for (const source of ordered) {
        for (const capability of setupProcessorCapabilities(source.providers)) {
          const declaration = capability.setup?.accountImport
          if (declaration !== undefined && !claimed.has(declaration.source))
            claimed.set(declaration.source, declaration)
        }
      }
      return Option.fromNullishOr(claimed.get(importSource))
    }),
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
