import {
  Context,
  Effect,
  Layer,
  Option,
  type Redacted,
  type Scope,
} from "effect"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"
import {
  accountCommitIdentity,
  accountPushRefusal,
  commitIdentitiesOnly,
  lackedScopes,
  pluginAccountsDeclaration,
  modelLoginsOnly,
  pluginAccountRows,
  spacePluginAccount,
  spacePluginAccountToken,
} from "#outer/plugins/plugin-accounts"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  familyNamesIn,
  knownAccountDeclarations,
} from "#outer/plugins/account-families"
import type { CommitIdentity } from "@outer/gate/contracts/folder-commits"
import type { PromptContribution } from "@outer/gate/contracts"

export type RepositoryAccount = {
  readonly pluginId: string
  readonly name: string
  readonly host: string
  readonly username: string
  readonly accountId: string | null
  readonly reason: string | null
  readonly pushRefusal: string | null
  readonly token: Effect.Effect<Option.Option<Redacted.Redacted>>
}

export type RepositoryAccountsApi = {
  readonly grant: (input: {
    readonly taskId: string
    readonly accounts: ReadonlyArray<RepositoryAccount>
  }) => Effect.Effect<void, never, Scope.Scope>
  readonly forTask: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<RepositoryAccount>>
}

export class RepositoryAccounts extends Context.Service<
  RepositoryAccounts,
  RepositoryAccountsApi
>()("@outer/distro/RepositoryAccounts") {}

type RepositoryAccountsGrant = {
  readonly accounts: ReadonlyArray<RepositoryAccount>
}

export const repositoryAccountsLayer = Layer.sync(RepositoryAccounts, () => {
  const granted = new Map<string, Array<RepositoryAccountsGrant>>()
  return RepositoryAccounts.of({
    grant: (input) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const held: RepositoryAccountsGrant = { accounts: input.accounts }
          granted.set(input.taskId, [
            ...(granted.get(input.taskId) ?? []),
            held,
          ])
          return held
        }),
        (held) =>
          Effect.sync(() => {
            const left = (granted.get(input.taskId) ?? []).filter(
              (grant) => grant !== held,
            )
            if (left.length === 0) granted.delete(input.taskId)
            else granted.set(input.taskId, left)
          }),
      ).pipe(Effect.asVoid),
    forTask: (taskId) =>
      Effect.sync(() => granted.get(taskId)?.at(-1)?.accounts ?? []),
  })
})

export class SpaceRepositoryAccounts extends Context.Service<
  SpaceRepositoryAccounts,
  {
    readonly forSpace: (
      spaceId: string,
    ) => Effect.Effect<ReadonlyArray<RepositoryAccount>>
  }
>()("@outer/distro/SpaceRepositoryAccounts") {}

export type AccountTokenServices = Effect.Services<
  ReturnType<typeof spacePluginAccountToken>
>

function spaceAccountPlugins(spaceId: string) {
  return Effect.gen(function* () {
    const pins = yield* (yield* SpaceRulesStore).current(spaceId).pipe(
      Effect.map((view) => view.file.plugins ?? []),
      Effect.catchIf(
        (cause) =>
          cause.code === "rules_missing" || cause.code === "space_missing",
        () => Effect.succeed([]),
      ),
    )
    const copies = yield* loadedPluginCopies
    return yield* Effect.forEach(
      pins.flatMap((pin) => {
        const plugin = copies.find(
          (copy) =>
            copy.pluginId === pin.id &&
            copy.places.some((place) => place.spaceId === spaceId),
        )
        if (plugin === undefined) return []
        const declared = pluginAccountsDeclaration(plugin)
        return Option.isSome(declared) &&
          !modelLoginsOnly(declared.value) &&
          !commitIdentitiesOnly(declared.value)
          ? [
              {
                plugin,
                declared: declared.value,
                name: plugin.artifact.manifest.displayName,
                options: pin.options,
              },
            ]
          : []
      }),
      (found) =>
        spacePluginAccount({
          spaceId,
          pluginId: found.plugin.pluginId,
          name: found.name,
        }).pipe(Effect.map((resolved) => ({ ...found, resolved }))),
    )
  })
}

const PUBLIC_REPOSITORY_HOST =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u

function isAllowedRepositoryHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  if (!PUBLIC_REPOSITORY_HOST.test(normalized)) return false
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".outer")
  )
    return false
  return true
}

export function spaceRepositoryAccounts(input: {
  readonly spaceId: string
  readonly services: Context.Context<AccountTokenServices>
}) {
  return spaceAccountPlugins(input.spaceId).pipe(
    Effect.map((plugins) =>
      plugins.flatMap(({ plugin, declared, name, resolved }) => {
        const repositories = declared.repositories
        if (repositories === undefined) return []
        const normalizedHost = repositories.host.trim().toLowerCase()
        if (!isAllowedRepositoryHost(normalizedHost)) return []
        const account =
          resolved.reason === null &&
          resolved.account !== null &&
          resolved.account.pluginId === plugin.pluginId
            ? resolved.account
            : null
        return [
          {
            pluginId: plugin.pluginId,
            name,
            host: normalizedHost,
            username: repositories.username,
            accountId: account?.accountId ?? null,
            reason:
              account === null
                ? (resolved.reason ??
                  `No ${name} account is set for this Space.`)
                : null,
            pushRefusal:
              account === null
                ? null
                : accountPushRefusal({
                    declaration: declared,
                    row: account,
                    name,
                  }),
            token:
              account === null
                ? Effect.succeed(Option.none<Redacted.Redacted>())
                : spacePluginAccountToken({
                    spaceId: input.spaceId,
                    pluginId: plugin.pluginId,
                    name,
                    accountId: account.accountId,
                    plugin,
                  }).pipe(Effect.provide(input.services)),
          } satisfies RepositoryAccount,
        ]
      }),
    ),
  )
}

export const spaceRepositoryAccountsLayer = Layer.effect(
  SpaceRepositoryAccounts,
  Effect.gen(function* () {
    const services = yield* Effect.context<AccountTokenServices>()
    return SpaceRepositoryAccounts.of({
      forSpace: (spaceId) =>
        spaceRepositoryAccounts({ spaceId, services }).pipe(
          Effect.provide(services),
          Effect.catch((cause) =>
            Effect.logWarning(
              "A Space's repository accounts could not be read, so a place on this computer reaches no repository host as the Space's account.",
              { spaceId, cause: cause.message },
            ).pipe(Effect.as([])),
          ),
        ),
    })
  }),
)

export type CommitAccount = {
  readonly pluginId: string
  readonly name: string
  readonly host: string
  readonly outerIsAuthor: boolean
  readonly account: string | null
  readonly reason: string | null
  readonly chosenInSpace: boolean
  readonly identity: Effect.Effect<
    Option.Option<CommitIdentity>,
    never,
    Effect.Services<ReturnType<typeof accountCommitIdentity>>
  >
}

export function spaceCommitAccounts(spaceId: string) {
  return spaceAccountPlugins(spaceId).pipe(
    Effect.map((plugins) =>
      plugins.flatMap(
        ({
          plugin,
          declared,
          name,
          options,
          resolved,
        }): Array<CommitAccount> => {
          const repositories = declared.repositories
          if (repositories === undefined) return []
          const row = resolved.reason === null ? resolved.account : null
          const setting = repositories.outerAuthorSetting
          return [
            {
              pluginId: plugin.pluginId,
              name,
              host: repositories.host.toLowerCase(),
              outerIsAuthor:
                setting === undefined || options?.[setting] !== false,
              account: row?.identity ?? null,
              reason: resolved.reason,
              chosenInSpace: resolved.shared || resolved.login !== null,
              identity:
                row === null
                  ? Effect.succeed(Option.none<CommitIdentity>())
                  : accountCommitIdentity({ row, plugin }),
            },
          ]
        },
      ),
    ),
  )
}

export type FolderCommitAccount = {
  readonly pluginId: string
  readonly name: string
  readonly identity: CommitAccount["identity"]
}

export function folderCommitAccount(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly personId: string | null
}) {
  return Effect.gen(function* () {
    const plugin = (yield* loadedPluginCopies).find(
      (copy) =>
        copy.pluginId === input.pluginId &&
        copy.places.some((place) => place.spaceId === input.spaceId),
    )
    if (plugin === undefined) return null
    const declared = pluginAccountsDeclaration(plugin)
    if (
      Option.isNone(declared) ||
      !declared.value.kinds.some((kind) => kind.commitIdentity === true)
    )
      return null
    const name = plugin.artifact.manifest.displayName
    const resolved = yield* spacePluginAccount({
      spaceId: input.spaceId,
      pluginId: input.pluginId,
      name,
    })
    const personId = input.personId ?? resolved.ownerId
    const chosen =
      personId === resolved.ownerId &&
      resolved.login !== null &&
      resolved.reason === null
        ? resolved.account
        : null
    const row =
      chosen ??
      (personId === null
        ? undefined
        : (yield* pluginAccountRows(personId, input.pluginId)).find(
            (candidate) => candidate.isDefault === 1,
          ))
    const account: FolderCommitAccount = {
      pluginId: input.pluginId,
      name,
      identity:
        row === undefined
          ? Effect.succeed(Option.none<CommitIdentity>())
          : accountCommitIdentity({ row, plugin }),
    }
    return account
  })
}

export function accountSections(spaceId: string) {
  return Effect.all([
    spaceAccountPlugins(spaceId).pipe(Effect.orElseSucceed(() => [])),
    knownAccountDeclarations,
  ]).pipe(
    Effect.map(([plugins, known]) =>
      plugins.flatMap(
        ({ plugin, declared, name, resolved }): Array<PromptContribution> => {
          if (resolved.reason !== null)
            return [
              {
                contributionId: `account.${plugin.pluginId}`,
                version: "1",
                content: `${name} is not offered in this Space: ${resolved.reason}`,
              },
            ]
          const account = resolved.account
          const lacking =
            account === null
              ? []
              : lackedScopes({ declaration: declared, row: account })
          if (account !== null && lacking.length > 0)
            return [
              {
                contributionId: `account.${plugin.pluginId}`,
                version: "1",
                content: `${name} is not offered in this Space: ${resolved.ownerName}'s ${familyNamesIn(known, account.family).name} account ${account.identity} has not allowed ${name}, so its tools are not connected. ${resolved.ownerName} can press Allow ${name} for ${account.identity} in the Space's settings.`,
              },
            ]
          const repositories = declared.repositories
          if (repositories === undefined || account === null) return []
          const host = repositories.host.toLowerCase()
          const pushRefusal = accountPushRefusal({
            declaration: declared,
            row: account,
            name,
          })
          return [
            {
              contributionId: `account.${plugin.pluginId}.repositories`,
              version: "1",
              content: `git and gh reach any repository on ${host} as ${name} account ${account.identity}, through Outer's proxy, which adds the token: nothing in your place holds it, and an https remote on ${host} needs no login of its own.${pushRefusal === null ? "" : ` A push or an API write there is refused: ${pushRefusal}`}`,
            },
          ]
        },
      ),
    ),
  )
}
