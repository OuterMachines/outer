import type { AccountAgents } from "@outer/gate/contracts/account-settings"

type ChoosableAccountConnection = {
  readonly accountId: string
  readonly providerId: string
  readonly connected: boolean
}

type FamilyAccountConnection = ChoosableAccountConnection & {
  readonly accountProviderId: string
  readonly selectedBy: ReadonlyArray<string>
}

export function withAccountSelections<
  C extends ChoosableAccountConnection & { readonly accountProviderId: string },
>(
  connections: ReadonlyArray<C>,
  agents: AccountAgents,
): ReadonlyArray<C & { readonly selectedBy: ReadonlyArray<string> }> {
  return connections.map((connection) => ({
    ...connection,
    selectedBy: Object.entries(agents)
      .filter(([, agent]) =>
        agent.harnesses.some(
          (harness) =>
            harness.accounts?.[connection.accountProviderId] ===
            connection.accountId,
        ),
      )
      .map(([agentId]) => agentId)
      .toSorted(),
  }))
}

export type HarnessSelections = Readonly<
  Record<string, Readonly<Record<string, string>>>
>

export function withHarnessSelections<
  C extends ChoosableAccountConnection & { readonly accountProviderId: string },
>(
  connections: ReadonlyArray<C>,
  selections: HarnessSelections,
): ReadonlyArray<C & { readonly selectedBy: ReadonlyArray<string> }> {
  return connections.map((connection) => ({
    ...connection,
    selectedBy: Object.entries(selections[connection.accountProviderId] ?? {})
      .filter(([, accountId]) => accountId === connection.accountId)
      .map(([processorId]) => processorId)
      .toSorted(),
  }))
}

type ProviderAccountChoice<C> = {
  readonly connection: C
  readonly selected: boolean
}

function chooseProviderAccountConnection<
  C extends ChoosableAccountConnection,
>(input: {
  readonly newestFirst: ReadonlyArray<C>
  readonly selectedAccountId: string | null
  readonly providerId: string
}): ProviderAccountChoice<C> | undefined {
  const usable = input.newestFirst.filter(
    (connection) =>
      connection.providerId === input.providerId && connection.connected,
  )
  if (input.selectedAccountId !== null) {
    const selected = usable.find(
      (connection) => connection.accountId === input.selectedAccountId,
    )
    return selected === undefined
      ? undefined
      : { connection: selected, selected: true }
  }
  const connection = usable[0]
  return connection === undefined ? undefined : { connection, selected: false }
}

function familiesOf<C extends FamilyAccountConnection>(
  newestFirst: ReadonlyArray<C>,
  providerId: string,
  processorId: string,
) {
  return [
    ...new Set(
      newestFirst
        .filter((connection) => connection.providerId === providerId)
        .map((connection) => connection.accountProviderId),
    ),
  ].map((family) => {
    const inFamily = newestFirst.filter(
      (connection) => connection.accountProviderId === family,
    )
    return {
      inFamily,
      selectedAccountId:
        inFamily.find((connection) =>
          connection.selectedBy.includes(processorId),
        )?.accountId ?? null,
    }
  })
}

export function chooseProviderAccountAcrossFamilies<
  C extends FamilyAccountConnection,
>(
  newestFirst: ReadonlyArray<C>,
  providerId: string,
  processorId: string,
): ProviderAccountChoice<C> | undefined {
  const families = familiesOf(newestFirst, providerId, processorId)
  const chosen = families.find((family) => family.selectedAccountId !== null)
  for (const family of chosen === undefined ? families : [chosen]) {
    const choice = chooseProviderAccountConnection({
      newestFirst: family.inFamily,
      selectedAccountId: family.selectedAccountId,
      providerId,
    })
    if (choice !== undefined) return choice
  }
  return undefined
}
