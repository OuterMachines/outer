import type {
  PluginAccountKind,
  PluginAccountsDeclaration,
} from "@outer/gate/contracts/account-settings"
import { Effect, Option } from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  type LoadedPlugin,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"

type DeclaredAccounts = {
  readonly pluginId: string
  readonly name: string
  readonly declaration: PluginAccountsDeclaration
}

export const familyNamesIn = (
  known: ReadonlyArray<DeclaredAccounts>,
  family: string,
) => {
  const owner = known.find((entry) =>
    entry.declaration.kinds.some((kind) => kind.family === family),
  )
  const kind = owner?.declaration.kinds.find(
    (candidate) => candidate.family === family,
  )
  return { name: kind?.familyName ?? owner?.name ?? family }
}

export function familyNames(family: string) {
  return knownAccountDeclarations.pipe(
    Effect.map((known) => familyNamesIn(known, family)),
  )
}

export const declaredFamilies = (declaration: PluginAccountsDeclaration) => [
  ...new Set([
    ...declaration.kinds.map((kind) => kind.family),
    ...(declaration.uses ?? []).map((use) => use.family),
  ]),
]

const ownedFamilies = (declaration: PluginAccountsDeclaration) => [
  ...new Set(declaration.kinds.map((kind) => kind.family)),
]

export const primaryFamily = (declaration: PluginAccountsDeclaration) =>
  declaration.kinds[0]?.family ?? declaration.uses?.[0]?.family ?? null

const noScopes: ReadonlyArray<string> = []

export const usedScopes = (
  declaration: PluginAccountsDeclaration,
  family: string,
) => declaration.uses?.find((use) => use.family === family)?.scopes ?? noScopes

const accountsOf = (plugin: LoadedPlugin) =>
  Option.fromNullishOr(plugin.artifact.contributions.contributes.accounts)

export const knownAccountDeclarations = Effect.gen(function* () {
  const known = new Map<string, DeclaredAccounts>()
  for (const plugin of yield* loadedPluginCopies) {
    if (known.has(plugin.pluginId)) continue
    const declared = accountsOf(plugin)
    if (Option.isSome(declared))
      known.set(plugin.pluginId, {
        pluginId: plugin.pluginId,
        name: plugin.artifact.manifest.displayName,
        declaration: declared.value,
      })
  }
  const distribution = yield* Effect.serviceOption(ProductDistributionService)
  if (Option.isSome(distribution))
    for (const plugin of distribution.value.plugins) {
      const pluginId = plugin.pluginJson.id
      const declaration = plugin.contributions.contributes.accounts
      if (known.has(pluginId) || declaration === undefined) continue
      known.set(pluginId, {
        pluginId,
        name: plugin.pluginJson.displayName,
        declaration,
      })
    }
  return [...known.values()]
})

export function accountsDeclarationOf(pluginId: string) {
  return knownAccountDeclarations.pipe(
    Effect.map((known) =>
      Option.fromNullishOr(known.find((entry) => entry.pluginId === pluginId)),
    ),
  )
}

export function familiesOfPlugin(pluginId: string) {
  return accountsDeclarationOf(pluginId).pipe(
    Effect.map((declared) =>
      Option.map(declared, (entry) => declaredFamilies(entry.declaration)),
    ),
  )
}

export function declaredKind(input: {
  readonly pluginId: string
  readonly kindId: string
}) {
  return accountsDeclarationOf(input.pluginId).pipe(
    Effect.map((declared) =>
      Option.flatMap(declared, (entry) =>
        Option.fromNullishOr(
          entry.declaration.kinds.find((kind) => kind.id === input.kindId),
        ),
      ),
    ),
  )
}

export function familyUsers(family: string) {
  return knownAccountDeclarations.pipe(
    Effect.map((known) =>
      known.filter((entry) =>
        declaredFamilies(entry.declaration).includes(family),
      ),
    ),
  )
}

export type OwnedKind = {
  readonly ownerId: string
  readonly ownerName: string
  readonly kind: PluginAccountKind
}

export function familyKinds(families: ReadonlyArray<string>) {
  return knownAccountDeclarations.pipe(
    Effect.map((known) =>
      known.flatMap((entry) =>
        entry.declaration.kinds
          .filter((kind) => families.includes(kind.family))
          .map(
            (kind): OwnedKind => ({
              ownerId: entry.pluginId,
              ownerName: entry.name,
              kind,
            }),
          ),
      ),
    ),
  )
}

export function rowFamily(input: {
  readonly pluginId: string
  readonly kindId: string
  readonly family: string | null
  readonly providerId: string | null
}) {
  return input.family !== null
    ? Effect.succeed(input.family)
    : declaredKind(input).pipe(
        Effect.map((kind) =>
          Option.match(kind, {
            onNone: () => input.providerId ?? input.pluginId,
            onSome: (declared) => declared.family,
          }),
        ),
      )
}

export const borrowedFamilies = (declaration: PluginAccountsDeclaration) => {
  const owned = ownedFamilies(declaration)
  return (declaration.uses ?? [])
    .map((use) => use.family)
    .filter((family) => !owned.includes(family))
}

export function accountsNotAllowed(input: {
  readonly pluginId: string
  readonly allowed: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const declared = yield* accountsDeclarationOf(input.pluginId)
    if (Option.isNone(declared)) return null
    const missing = borrowedFamilies(declared.value.declaration).filter(
      (family) => !input.allowed.includes(family),
    )
    if (missing.length === 0) return null
    const known = yield* knownAccountDeclarations
    const names = missing.map((family) => familyNamesIn(known, family).name)
    return `${declared.value.name} will use your ${names.join(" and ")} accounts. Turn it on again with grants.accounts naming ${missing.join(", ")} to allow it.`
  })
}
