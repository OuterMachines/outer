import {
  listPersonProviderAuth,
  updateProviderAuth,
} from "#outer/users/services/users-auth-service"
import { processorAccountsAlreadyImported } from "#outer/processor-setup/account-import-state"
import {
  PROCESSOR_SETUP_STATUS_SCHEMA_VERSION,
  type ProcessorSetupImportResult,
  type ProcessorSetupStatus,
} from "@outer/gate/contracts/processor-setup"
import type {
  GatewayProviderAuthListResult,
  ProviderAuthUpdateInput,
} from "@outer/gate/contracts/users-auth"
import { Data, Effect, Option } from "effect"
import {
  keychainImportableProviderIds,
  planProcessorAccountImport,
} from "#outer/processor-setup/account-import"
import {
  readAccountIdentitySource,
  readAccountImportSource,
  readAdditionalAccountFile,
} from "#outer/processor-setup/imported-login-source"
import {
  type AccountSourceUnreadableError,
  ProcessorSetupProbes,
} from "#outer/processor-setup/processor-setup-probes"
import {
  type ProcessorSetupCandidate,
  processorCustody,
  processorRunnable,
  processorOnThisComputer,
  processorSetupEntry,
  processorSignIn,
  installedMarketplaceProcessorCandidates,
  productProcessorCandidates,
} from "#outer/processor-setup/processor-setup-status"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { setupPermissionsStatus } from "#outer/processor-setup/setup-permissions"

export class ProcessorSetupImportError extends Data.TaggedError(
  "ProcessorSetupImportError",
)<{
  readonly code:
    | "unknown_source"
    | "nothing_to_import"
    | "hosted"
    | "source_unreadable"
  readonly message: string
}> {}

type ProviderAuthList = GatewayProviderAuthListResult["providers"]

function candidateOrder(
  left: ProcessorSetupCandidate,
  right: ProcessorSetupCandidate,
) {
  if (left.source !== right.source) return left.source === "product" ? -1 : 1
  if (left.installed !== right.installed) return left.installed ? -1 : 1
  return left.displayName < right.displayName
    ? -1
    : left.displayName > right.displayName
      ? 1
      : 0
}

function listCandidates(personId: string) {
  return Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const lifecycle = yield* (yield* ProductPluginLifecycleService)
      .snapshot({ personId })
      .pipe(
        Effect.map((snapshot) => snapshot.plugins),
        Effect.orElseSucceed(() => []),
      )
    const product = productProcessorCandidates({
      plugins: distribution.plugins.map((plugin) => ({
        pluginId: plugin.pluginJson.id,
        displayName: plugin.pluginJson.displayName,
        description: plugin.pluginJson.description,
        providers: plugin.contributions.contributes.providers ?? [],
        runtimePacks: plugin.pluginJson.runtimePacks ?? [],
      })),
      lifecycle,
    })
    const productIds = new Set(
      distribution.plugins.map((plugin) => plugin.pluginJson.id),
    )
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      personId,
    ).pipe(Effect.orElseSucceed(() => []))
    const installed = installedMarketplaceProcessorCandidates({
      sources,
      knownPluginIds: productIds,
    })
    return [...product, ...installed].sort(candidateOrder)
  })
}

function packStatuses(candidates: ReadonlyArray<ProcessorSetupCandidate>) {
  return Effect.gen(function* () {
    const authority = yield* RuntimePackOperationAuthority
    const selectedComputerId = yield* (yield* LocalComputerIdentity)
      .current()
      .pipe(
        Effect.map((computer) => Option.some(computer.computerId)),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
    return new Map(
      yield* Effect.forEach(
        candidates,
        (candidate) =>
          Effect.gen(function* () {
            if (
              Option.isNone(selectedComputerId) ||
              candidate.runtimePacks.length === 0 ||
              !candidate.installed
            )
              return [candidate.pluginId, null] as const
            const environment = yield* runtimePackHostEnvironment
            const statuses = yield* Effect.forEach(
              candidate.runtimePacks,
              (requirement) =>
                authority.project({
                  capability: { kind: "plugin", pluginId: candidate.pluginId },
                  capabilityLabel: candidate.displayName,
                  selectedComputerId: selectedComputerId.value,
                  requirement,
                  environment,
                  action: "inspect",
                }),
            ).pipe(Effect.orElseSucceed(() => null))
            return [candidate.pluginId, statuses] as const
          }),
        { concurrency: 4 },
      ),
    )
  })
}

function providerAuthList() {
  return listPersonProviderAuth().pipe(
    Effect.map((result) => result.providers),
    Effect.orElseSucceed((): ProviderAuthList => []),
  )
}

function importPlan(
  candidate: ProcessorSetupCandidate,
  providers: ProviderAuthList,
) {
  return Effect.gen(function* () {
    const declaration = candidate.setup?.accountImport
    if (!declaration) return null
    const unreadable = (cause: AccountSourceUnreadableError) =>
      new ProcessorSetupImportError({
        code: "source_unreadable",
        message: cause.message,
      })
    const fileText = yield* readAccountImportSource(declaration).pipe(
      Effect.mapError(unreadable),
    )
    if (Option.isNone(fileText)) return null
    const accountText = yield* readAccountIdentitySource(declaration).pipe(
      Effect.mapError(unreadable),
    )
    return planProcessorAccountImport({
      declaration,
      fileText: fileText.value,
      accountText: Option.getOrUndefined(accountText),
      providers,
    })
  })
}

function accountImportStatus(
  candidate: ProcessorSetupCandidate,
  providers: ProviderAuthList,
) {
  return Effect.gen(function* () {
    const declaration = candidate.setup?.accountImport
    if (!declaration) return { providerIds: [], imported: false }
    const probes = yield* ProcessorSetupProbes
    const database =
      declaration.database === undefined
        ? Option.none<string>()
        : yield* probes.readAccountDatabase(declaration.database.location)
    const accountText = yield* readAccountIdentitySource(declaration).pipe(
      Effect.catchTag("AccountSourceUnreadableError", () =>
        Effect.succeed(Option.none<string>()),
      ),
    )
    if (
      Option.isNone(database) &&
      declaration.keychain !== undefined &&
      (yield* probes.hasAccountKeychain(declaration.keychain.service))
    )
      return {
        providerIds: keychainImportableProviderIds({
          declaration,
          accountText: Option.getOrUndefined(accountText),
          providers,
        }),
        imported: false,
      }
    const fileText = yield* (
      declaration.database?.additionalToFile
        ? readAdditionalAccountFile(declaration, database)
        : Option.isSome(database)
          ? Effect.succeed(database)
          : probes.readAccountFile(declaration.location)
    ).pipe(
      Effect.catchTag("AccountSourceUnreadableError", () =>
        Effect.succeed(Option.none<string>()),
      ),
    )
    if (Option.isNone(fileText)) return { providerIds: [], imported: false }
    const plan = planProcessorAccountImport({
      declaration,
      fileText: fileText.value,
      accountText: Option.getOrUndefined(accountText),
      providers,
    })
    return {
      providerIds: plan.imports.map((entry) => entry.providerId),
      imported: yield* processorAccountsAlreadyImported(
        plan.imports,
        providers,
      ),
    }
  })
}

function buildStatus(input: {
  readonly personId: string
  readonly candidates: ReadonlyArray<ProcessorSetupCandidate>
  readonly providers: ProviderAuthList
}) {
  return Effect.gen(function* () {
    const probes = yield* ProcessorSetupProbes
    const host = yield* probes.host()
    const statuses = yield* packStatuses(input.candidates)
    const processors = yield* Effect.forEach(
      input.candidates,
      (candidate) =>
        Effect.gen(function* () {
          const probe = candidate.setup?.signIn
          const observed =
            probe === undefined ? null : yield* probes.signIn(probe)
          const observation = candidate.installed ? observed : null
          const installedHere = yield* probes.present(
            candidate.setup?.presence ?? [],
          )
          const importable = yield* accountImportStatus(
            candidate,
            input.providers,
          )
          const signIn = processorSignIn({
            candidate,
            observation,
            custody: processorCustody({
              candidate,
              providers: input.providers,
            }),
            importableProviderIds: importable.providerIds,
            accountsImported: importable.imported,
          })
          return processorSetupEntry({
            candidate,
            onThisComputer: processorOnThisComputer({
              installed: installedHere,
              signIn: observed,
              reported: signIn.state,
            }),
            runnable: processorRunnable({
              candidate,
              statuses: statuses.get(candidate.pluginId) ?? null,
            }),
            signIn,
          })
        }),
      { concurrency: 4 },
    )
    const status: ProcessorSetupStatus = {
      schemaVersion: PROCESSOR_SETUP_STATUS_SCHEMA_VERSION,
      host,
      processors,
      permissions: yield* setupPermissionsStatus({
        personId: input.personId,
        host,
      }),
    }
    return status
  })
}

export function declaredHarnessOptions(personId: string) {
  return listCandidates(personId).pipe(
    Effect.map(
      (candidates) =>
        new Map(
          candidates.flatMap((candidate) =>
            candidate.processorId === null
              ? []
              : [
                  [
                    candidate.processorId,
                    candidate.setup?.options ?? [],
                  ] as const,
                ],
          ),
        ),
    ),
  )
}

export function processorSetupStatus(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const candidates = yield* listCandidates(input.personId)
    const providers = yield* providerAuthList()
    return yield* buildStatus({
      personId: input.personId,
      candidates,
      providers,
    })
  })
}

export function importProcessorAccounts(input: {
  readonly personId: string
  readonly source: string
}) {
  return Effect.gen(function* () {
    const probes = yield* ProcessorSetupProbes
    if ((yield* probes.host()) !== "local")
      return yield* new ProcessorSetupImportError({
        code: "hosted",
        message: "Accounts can only be imported on the computer that has them.",
      })
    const candidates = yield* listCandidates(input.personId)
    const productSources = new Set(
      candidates.flatMap((item) =>
        item.source === "product" && item.setup?.accountImport !== undefined
          ? [item.setup.accountImport.source]
          : [],
      ),
    )
    const candidate = candidates.find(
      (item) =>
        item.installed &&
        item.setup?.accountImport?.source === input.source &&
        (item.source === "product" || !productSources.has(input.source)),
    )
    if (!candidate)
      return yield* new ProcessorSetupImportError({
        code: "unknown_source",
        message: "No installed processor imports accounts from that source.",
      })
    const plan = yield* importPlan(candidate, yield* providerAuthList())
    if (plan === null || plan.imports.length === 0)
      return yield* new ProcessorSetupImportError({
        code: "nothing_to_import",
        message: "No accounts that Outer can use were found.",
      })
    const importedProviderIds: string[] = []
    const skipped = [...plan.skipped]
    for (const entry of plan.imports) {
      let update: ProviderAuthUpdateInput =
        entry.credentialType === "api_key"
          ? {
              providerId: entry.providerId,
              importSource: input.source,
              credentialType: "api_key",
              apiKey: entry.apiKey,
              connected: true,
            }
          : {
              providerId: entry.providerId,
              importSource: input.source,
              credentialType: "oauth",
              credentials: { ...entry.credentials },
              connected: true,
            }
      if (entry.accountProviderId !== undefined)
        update = { ...update, accountProviderId: entry.accountProviderId }
      if (entry.methodId !== undefined)
        update = { ...update, methodId: entry.methodId }
      const outcome = yield* updateProviderAuth(update)
      if (!outcome.imported)
        skipped.push({
          providerId: entry.providerId,
          reason: "already_connected",
        })
      else importedProviderIds.push(entry.providerId)
    }
    const status = yield* buildStatus({
      personId: input.personId,
      candidates,
      providers: yield* providerAuthList(),
    })
    const result: ProcessorSetupImportResult = {
      source: input.source,
      importedProviderIds: [...new Set(importedProviderIds)],
      skipped,
      status,
    }
    return result
  })
}
