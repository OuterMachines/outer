import { useResource } from "@outer/constellation/react-dom"
import type { UserPluginAccounts } from "@outer/gate/contracts/user-plugins"
import {
  Button,
  FormLoading,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  StatusBadge,
  Text,
} from "@outer/ui-react"

import { APP_SETTINGS_SECTION_COPY } from "#internal/app-settings-contract"
import { OuterPluginsResource } from "#internal/plugins"
import type { PluginListing, PluginsCatalog } from "#internal/plugins-contract"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { pluginPageQuery } from "#plugins"

type UserPluginAccount = UserPluginAccounts["accounts"][number]
type UserPluginAccountKind = UserPluginAccounts["kinds"][number]

type AccountFamily = {
  readonly id: string
  readonly title: string
  readonly ownerName: string
  readonly manage: PluginListing
  readonly accounts: ReadonlyArray<UserPluginAccount>
}

type FamilyHolding = {
  ownKind: UserPluginAccountKind | undefined
  owner: PluginListing | undefined
  borrowedFrom: NonNullable<UserPluginAccountKind["owner"]> | undefined
  readonly holder: PluginListing
  readonly accounts: Map<string, UserPluginAccount>
}

const pluginFamily = (listing: PluginListing) =>
  `plugin:${listing.pluginId ?? listing.id}`

const accountFamiliesOf = (
  catalog: PluginsCatalog,
): ReadonlyArray<AccountFamily> => {
  const listings = catalog.sections.flatMap((section) => section.plugins)
  const holdings = new Map<string, FamilyHolding>()
  const holdingOf = (family: string, listing: PluginListing) => {
    const known = holdings.get(family)
    if (known !== undefined) return known
    const created: FamilyHolding = {
      ownKind: undefined,
      owner: undefined,
      borrowedFrom: undefined,
      holder: listing,
      accounts: new Map(),
    }
    holdings.set(family, created)
    return created
  }
  for (const listing of listings) {
    const accounts = listing.accounts
    if (accounts === undefined) continue
    for (const kind of accounts.kinds) {
      const holding = holdingOf(kind.family ?? pluginFamily(listing), listing)
      if (kind.owner === undefined) {
        holding.ownKind ??= kind
        holding.owner ??= listing
      } else holding.borrowedFrom ??= kind.owner
    }
    for (const account of accounts.accounts) {
      const family =
        account.family ??
        accounts.kinds.find((kind) => kind.kindId === account.kindId)?.family ??
        pluginFamily(listing)
      const holding = holdingOf(family, listing)
      if (!holding.accounts.has(account.accountId))
        holding.accounts.set(account.accountId, account)
    }
  }
  return [...holdings]
    .flatMap(([id, holding]) => {
      const accounts = [...holding.accounts.values()]
      if (
        accounts.length === 0 ||
        accounts.some((account) => account.egressOnly)
      )
        return []
      const ownerName =
        holding.owner?.name ?? holding.borrowedFrom?.displayName ?? id
      const borrowedOwner =
        holding.borrowedFrom === undefined
          ? undefined
          : listings.find(
              (listing) =>
                listing.pluginId === holding.borrowedFrom?.pluginId &&
                listing.accounts !== undefined,
            )
      return [
        {
          id,
          title:
            holding.ownKind?.commitIdentity === true
              ? holding.ownKind.label
              : `${ownerName} accounts`,
          ownerName,
          manage: holding.owner ?? borrowedOwner ?? holding.holder,
          accounts: accounts.toSorted(
            (left, right) => Number(right.default) - Number(left.default),
          ),
        },
      ]
    })
    .toSorted((left, right) => left.title.localeCompare(right.title))
}

const accountDetail = (account: UserPluginAccount) =>
  account.problem ??
  [
    ...(account.identity === account.label ? [] : [account.identity]),
    account.added,
    ...(account.keptOn === null ? [] : [`Kept on ${account.keptOn}`]),
  ].join(" · ")

export const AccountsSettingsPage = () => {
  const copy = APP_SETTINGS_SECTION_COPY.accounts
  const state = useResource(OuterPluginsResource, { version: 1 })
  const navigation = useOuterRootViewNavigation()
  const catalog =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const families = catalog === undefined ? [] : accountFamiliesOf(catalog)
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      {catalog === undefined ? (
        state.status === "failed" ? (
          <p role="alert">
            Your accounts could not be read. Reopen this page to try again.
          </p>
        ) : (
          <FormLoading presentation="settings" />
        )
      ) : families.length === 0 ? (
        <Text tone="subtle">
          No accounts yet. Plugins such as Google and GitHub add them on their
          pages.
        </Text>
      ) : (
        families.map((family) => (
          <SettingsGroup
            key={family.id}
            label={family.title}
            variant="page"
            action={
              <Button
                size="settings"
                variant="native"
                onPress={() =>
                  navigation.open("/plugins", pluginPageQuery(family.manage.id))
                }
              >
                {`Manage in ${family.ownerName}`}
              </Button>
            }
          >
            {family.accounts.map((account) => (
              <SettingsRow
                key={account.accountId}
                variant="page"
                title={
                  account.default ? `${account.label} · Default` : account.label
                }
                description={accountDetail(account)}
                control={{
                  kind: "custom",
                  node:
                    account.problem === null ? (
                      <StatusBadge signal="complete" label="Connected" />
                    ) : (
                      <StatusBadge signal="error" label="Not working" />
                    ),
                }}
              />
            ))}
          </SettingsGroup>
        ))
      )}
    </SettingsPage>
  )
}
