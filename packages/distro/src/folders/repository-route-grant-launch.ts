import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  type FolderCredentialBindingRef,
  type SpaceFolder,
  SpaceFolderError,
  type TaskFolderBinding,
  TaskFolderBindingSetSchema,
} from "@outer/gate/contracts/space-folders"
import type { SettlementDiagnostic } from "@outer/gate/contracts/task"
import {
  Context as EffectContext,
  Data,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Scope,
} from "effect"
import {
  type MintRepositoryRouteGrantInput,
  type RepositoryRouteGrant,
  RepositoryRouteGrantRepository,
  type RepositoryRouteLaunchBinding,
} from "#outer/egress/repository-route-grant"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type RepositoryAccount,
  RepositoryAccounts,
  SpaceRepositoryAccounts,
} from "#outer/plugins/repository-accounts"
import {
  mintRepositoryRouteGrantsForLaunch,
  repositoryRemoteFromDescriptor,
  type RepositoryRouteAccountHost,
  type RepositoryRouteGrantLaunchFolder,
  type RepositoryRouteGrantPlanSkip,
  repositoryRouteOperationsForAccess,
} from "#outer/folders/repository-route-grant-minting"

export type FolderCredentialRefResolution =
  MintRepositoryRouteGrantInput["credential"]

export class FolderCredentialRefResolverError extends Data.TaggedError(
  "FolderCredentialRefResolverError",
)<{
  readonly code: "binding_unavailable" | "credential_unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

export type FolderCredentialRefResolverApi = {
  readonly resolve: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly folderId: string
    readonly remote: string
    readonly credentialBinding: FolderCredentialBindingRef
  }) => Effect.Effect<
    FolderCredentialRefResolution | null,
    FolderCredentialRefResolverError
  >
}

export class FolderCredentialRefResolver extends EffectContext.Service<
  FolderCredentialRefResolver,
  FolderCredentialRefResolverApi
>()("@outer/distro/FolderCredentialRefResolver") {}

export class RepositoryRouteGrantLaunchError extends Data.TaggedError(
  "RepositoryRouteGrantLaunchError",
)<{
  readonly code:
    | "task_bindings_unreadable"
    | "credential_resolution_failed"
    | "grant_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

type WorkspaceLaunchBinding = Pick<
  Extract<TaskFolderBinding, { readonly kind: "workspace" }>,
  "kind" | "folderId" | "access"
>

type RepositoryRouteGrantLaunchRead = {
  readonly binding: WorkspaceLaunchBinding
  readonly folder: Pick<
    SpaceFolder,
    | "folderId"
    | "family"
    | "descriptor"
    | "remotes"
    | "credentialBinding"
    | "generation"
  >
}

type RepositoryRouteGrantLaunchReader = {
  readonly readActiveWorkspaceFolders: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly taskId: string
  }) => Effect.Effect<
    ReadonlyArray<RepositoryRouteGrantLaunchRead>,
    SpaceFolderError
  >
}

type RepositoryRouteGrantLaunchSkip =
  | RepositoryRouteGrantPlanSkip
  | {
      readonly folderId: string
      readonly reason: "credential_binding_unresolved"
    }
  | {
      readonly reason: "account"
      readonly code: "repository_route_skipped" | "repository_route_read_only"
      readonly summary: string
    }

type ReportedSkipReason = Exclude<
  RepositoryRouteGrantLaunchSkip["reason"],
  "no_credential_binding" | "account"
>

const SKIP_REASONS = {
  unsupported_remote_scheme:
    "its remote is an SSH or other URL that is not https or http",
  remote_embeds_userinfo: "its remote URL carries a user name or password",
  remote_path_not_repository: "its remote URL names no repository path",
  credential_binding_unresolved: "its credential binding could not be read",
} satisfies Record<ReportedSkipReason, string>

export function repositoryRouteSkipDiagnostics(
  skipped: ReadonlyArray<RepositoryRouteGrantLaunchSkip>,
): ReadonlyArray<SettlementDiagnostic> {
  return skipped.flatMap((skip) =>
    skip.reason === "no_credential_binding"
      ? []
      : skip.reason === "account"
        ? [{ code: skip.code, summary: skip.summary }]
        : [
            {
              code: "repository_route_skipped",
              summary: `Repository Folder ${skip.folderId} is not given its credential in this place because ${SKIP_REASONS[skip.reason]}, so git reaches its remote with whatever credentials the place already has.`,
            },
          ],
  )
}

type RepositoryRouteGrantLaunchFolders = {
  readonly folders: ReadonlyArray<RepositoryRouteGrantLaunchFolder>
  readonly skipped: ReadonlyArray<RepositoryRouteGrantLaunchSkip>
}

type RepositoryRouteGrantLaunchInput = {
  readonly binding: RepositoryRouteLaunchBinding
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly personId: string
  readonly spaceId: string
  readonly taskId: string
  readonly expiresAt: string
}

type RepositoryRouteGrantLaunch = {
  readonly grants: ReadonlyArray<RepositoryRouteGrant>
  readonly skipped: ReadonlyArray<RepositoryRouteGrantLaunchSkip>
  readonly release: Effect.Effect<void>
}

type RepositoryRouteGrantLaunchMinterApi = {
  readonly mintForLaunch: (
    input: RepositoryRouteGrantLaunchInput,
  ) => Effect.Effect<
    RepositoryRouteGrantLaunch,
    RepositoryRouteGrantLaunchError
  >
}

export class RepositoryRouteGrantLaunchMinter extends EffectContext.Service<
  RepositoryRouteGrantLaunchMinter,
  RepositoryRouteGrantLaunchMinterApi
>()("@outer/distro/RepositoryRouteGrantLaunchMinter") {}

const emptyLaunch: RepositoryRouteGrantLaunch = {
  grants: [],
  skipped: [],
  release: Effect.void,
}

const SSH_REMOTE = /^(?:ssh:\/\/)?(?:[^@/\s]+@)?([^:/\s]+)[:/]/u

function sshRemoteAccount(
  remote: string,
  accounts: ReadonlyArray<RepositoryAccount>,
) {
  const url = URL.parse(remote)
  if (url !== null && url.protocol !== "ssh:") return undefined
  const host = SSH_REMOTE.exec(remote)?.[1]?.toLowerCase()
  return accounts.find(
    (account) => account.host === host && account.accountId !== null,
  )
}

function sshRemoteSkip(input: {
  readonly folderId: string
  readonly remote: string
  readonly accounts: ReadonlyArray<RepositoryAccount>
}): RepositoryRouteGrantLaunchSkip | undefined {
  const account = sshRemoteAccount(input.remote, input.accounts)
  return account === undefined
    ? undefined
    : {
        reason: "account",
        code: "repository_route_skipped",
        summary: `Repository Folder ${input.folderId} reaches ${account.host} over SSH (${input.remote}), so it does not use the Space's ${account.name} account; git there uses only the SSH keys the place already has. Point its remote at https://${account.host}/ to use the account.`,
      }
}

function repositoryRouteAccountHosts(
  accounts: ReadonlyArray<RepositoryAccount>,
): ReadonlyArray<RepositoryRouteAccountHost> {
  return accounts.flatMap((account) =>
    account.accountId === null
      ? []
      : [
          {
            host: account.host,
            operations: repositoryRouteOperationsForAccess(
              account.pushRefusal === null ? "read_write" : "read_only",
            ),
            credential: {
              ref: {
                kind: "plugin_account",
                pluginId: account.pluginId,
                accountId: account.accountId,
                pushRefusal: account.pushRefusal,
              },
              username: account.username,
              schemes: ["basic", "token", "bearer"],
              providerNarrowing: "unsupported",
            },
          },
        ],
  )
}

function resolveRepositoryRouteGrantLaunchFolders(input: {
  readonly reads: ReadonlyArray<RepositoryRouteGrantLaunchRead>
  readonly credentialResolver: Option.Option<FolderCredentialRefResolverApi>
  readonly accounts: ReadonlyArray<RepositoryAccount>
  readonly personId: string
  readonly spaceId: string
}): Effect.Effect<
  RepositoryRouteGrantLaunchFolders,
  FolderCredentialRefResolverError
> {
  return Effect.gen(function* () {
    const folders: RepositoryRouteGrantLaunchFolder[] = []
    const skipped: RepositoryRouteGrantLaunchSkip[] = []
    for (const read of input.reads) {
      if (read.binding.kind !== "workspace") continue
      if (read.folder.family !== "materializable_file_tree") continue
      const remote =
        repositoryRemoteFromDescriptor(read.folder.descriptor) ??
        read.folder.remotes?.find((entry) => entry.name === "origin")?.url ??
        read.folder.remotes?.[0]?.url ??
        null
      if (remote === null) continue
      const folderId = String(read.folder.folderId)
      const credentialBinding = read.folder.credentialBinding
      if (credentialBinding === null) {
        const skip = sshRemoteSkip({
          folderId,
          remote,
          accounts: input.accounts,
        })
        if (skip !== undefined) skipped.push(skip)
        folders.push({
          folderId,
          remote,
          access: read.binding.access,
          credential: null,
        })
        continue
      }
      if (Option.isNone(input.credentialResolver)) {
        return yield* Effect.fail(
          new FolderCredentialRefResolverError({
            code: "binding_unavailable",
            message:
              "A bound repository requires an available host credential binding authority.",
          }),
        )
      }
      const credential = yield* input.credentialResolver.value.resolve({
        personId: input.personId,
        spaceId: input.spaceId,
        folderId,
        remote,
        credentialBinding,
      })
      if (credential === null) {
        return yield* Effect.fail(
          new FolderCredentialRefResolverError({
            code: "binding_unavailable",
            message:
              "A bound repository requires an available host credential binding authority.",
          }),
        )
      }
      folders.push({
        folderId,
        remote,
        access: read.binding.access,
        credential,
        sourceBinding: {
          folderId: read.folder.folderId,
          bindingId: credentialBinding.bindingId,
          folderGeneration: read.folder.generation,
        },
      })
    }
    return { folders, skipped }
  })
}

function makeRepositoryRouteGrantLaunchMinter(deps: {
  readonly reader: RepositoryRouteGrantLaunchReader
  readonly routes: EffectContext.Service.Shape<
    typeof RepositoryRouteGrantRepository
  >
  readonly credentialResolver: Option.Option<FolderCredentialRefResolverApi>
  readonly accounts: Option.Option<
    EffectContext.Service.Shape<typeof RepositoryAccounts>
  >
  readonly spaceAccounts: EffectContext.Service.Shape<
    typeof SpaceRepositoryAccounts
  >
}): RepositoryRouteGrantLaunchMinterApi {
  return {
    mintForLaunch: (input) =>
      Effect.gen(function* () {
        const reads = yield* deps.reader
          .readActiveWorkspaceFolders({
            ownerPrincipal: input.ownerPrincipal,
            taskId: input.taskId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new RepositoryRouteGrantLaunchError({
                  code: "task_bindings_unreadable",
                  message: `Attempt ${input.binding.egressAttemptId} could not read the committed Folder bindings of Task ${input.taskId} before minting repository route grants.`,
                  cause,
                }),
            ),
          )
        const granted = Option.isSome(deps.accounts)
          ? yield* deps.accounts.value.forTask(input.taskId)
          : []
        const placeAccounts =
          granted.length > 0
            ? []
            : yield* deps.spaceAccounts.forSpace(input.spaceId)
        const accounts = granted.length > 0 ? granted : placeAccounts
        const accountHosts = repositoryRouteAccountHosts(accounts)
        const resolved = yield* resolveRepositoryRouteGrantLaunchFolders({
          reads,
          credentialResolver: deps.credentialResolver,
          accounts,
          personId: input.personId,
          spaceId: input.spaceId,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new RepositoryRouteGrantLaunchError({
                code: "credential_resolution_failed",
                message: `Attempt ${input.binding.egressAttemptId} could not resolve a Folder credential binding for Task ${input.taskId}: ${cause.message}`,
                cause,
              }),
          ),
        )
        if (resolved.folders.length === 0 && accountHosts.length === 0) {
          return { ...emptyLaunch, skipped: resolved.skipped }
        }
        const scope = yield* Scope.make()
        const release = Scope.close(scope, Exit.void)
        const minted = yield* Effect.gen(function* () {
          if (placeAccounts.length > 0 && Option.isSome(deps.accounts))
            yield* deps.accounts.value
              .grant({ taskId: input.taskId, accounts: placeAccounts })
              .pipe(Scope.provide(scope))
          return yield* mintRepositoryRouteGrantsForLaunch({
            binding: input.binding,
            spaceId: input.spaceId,
            personId: input.personId,
            taskId: input.taskId,
            folders: resolved.folders,
            accountHosts,
            expiresAt: input.expiresAt,
          }).pipe(
            Effect.provideService(RepositoryRouteGrantRepository, deps.routes),
            Scope.provide(scope),
            Effect.mapError(
              (cause) =>
                new RepositoryRouteGrantLaunchError({
                  code: "grant_refused",
                  message: `Attempt ${input.binding.egressAttemptId} could not mint repository route grants for Task ${input.taskId}: ${cause.message}`,
                  cause,
                }),
            ),
          )
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? Effect.void : release,
          ),
        )
        return {
          grants: minted.grants,
          skipped: [...resolved.skipped, ...minted.skipped],
          release,
        }
      }),
  }
}

const decodeTaskFolderBindingSet = Schema.decodeUnknownEffect(
  TaskFolderBindingSetSchema,
)

function repositoryRouteGrantLaunchReaderFromRepository(
  repository: EffectContext.Service.Shape<typeof SpaceFolderRepository>,
): RepositoryRouteGrantLaunchReader {
  return {
    readActiveWorkspaceFolders: (input) =>
      Effect.gen(function* () {
        const task = yield* repository.getTaskRecord(input.taskId)
        const bindingSet = yield* decodeTaskFolderBindingSet(
          task.folderBindings,
        ).pipe(
          Effect.mapError(
            () =>
              new SpaceFolderError({
                code: "binding_generation_stale",
                message: "The Task Folder binding set is malformed.",
              }),
          ),
        )
        const bindings = bindingSet.bindings.filter(
          (binding) =>
            binding.kind === "workspace" && binding.status === "active",
        )
        if (bindings.length === 0) return []
        return yield* repository.readProvisionBindings(input.ownerPrincipal, {
          taskId: input.taskId,
          bindings,
        })
      }),
  }
}

export const repositoryRouteGrantLaunchMinterLayer = Layer.effect(
  RepositoryRouteGrantLaunchMinter,
  Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const routes = yield* RepositoryRouteGrantRepository
    const credentialResolver = yield* Effect.serviceOption(
      FolderCredentialRefResolver,
    )
    return RepositoryRouteGrantLaunchMinter.of(
      makeRepositoryRouteGrantLaunchMinter({
        reader: repositoryRouteGrantLaunchReaderFromRepository(repository),
        routes,
        credentialResolver,
        accounts: yield* Effect.serviceOption(RepositoryAccounts),
        spaceAccounts: yield* SpaceRepositoryAccounts,
      }),
    )
  }),
)
