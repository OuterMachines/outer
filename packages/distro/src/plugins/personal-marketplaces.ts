import type { ProductPluginMarketplaceCommand } from "@outer/gate/contracts/product-plugin-lifecycle"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Effect } from "effect"
import { eq } from "drizzle-orm"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { resolveMarketplaceAddress } from "#outer/distribution/marketplace-feeds"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"

export class PersonalMarketplaceError extends Data.TaggedError(
  "PersonalMarketplaceError",
)<{
  readonly code: "unavailable" | "invalid" | "unreachable" | "not_found"
  readonly message: string
  readonly cause?: unknown
}> {}

const personalMarketplaceAddresses = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  const owners = yield* db
    .selectDistinct({ personId: outerUserSpaces.ownerPrincipalId })
    .from(outerUserSpaces)
    .where(eq(outerUserSpaces.ownerPrincipalKind, "context_identity"))
    .all()
  const addresses = yield* Effect.forEach(owners, ({ personId }) =>
    accountSettingsForPerson(personId).pipe(
      Effect.map(
        (settings) =>
          settings?.marketplaces?.map((entry) => entry.address) ?? [],
      ),
    ),
  )
  return [...new Set(addresses.flat())]
})

const productMarketplace = Effect.gen(function* () {
  const marketplace = (yield* ProductDistributionService).marketplace
  if (marketplace === undefined)
    return yield* new PersonalMarketplaceError({
      code: "unavailable",
      message:
        "This Gateway reads no plugin marketplace, so it cannot add one of yours.",
    })
  return marketplace
})

export const syncPersonalMarketplaces = Effect.gen(function* () {
  const marketplace = (yield* ProductDistributionService).marketplace
  if (marketplace === undefined) return
  yield* marketplace.setPersonal(yield* personalMarketplaceAddresses)
})

export function changePersonalMarketplaces(input: {
  readonly personId: string
  readonly command: ProductPluginMarketplaceCommand
}) {
  return Effect.gen(function* () {
    const marketplace = yield* productMarketplace
    const held = yield* personalMarketplaceAddresses
    if (input.command.kind === "add") {
      const address = yield* resolveMarketplaceAddress(
        input.command.address,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new PersonalMarketplaceError({
              code: "invalid",
              message: cause.message,
              cause,
            }),
        ),
      )
      const product = (yield* marketplace.feeds).find((feed) => !feed.personal)
      if (product?.address === address)
        return yield* new PersonalMarketplaceError({
          code: "invalid",
          message: "That is the product's own marketplace.",
        })
      const read = yield* marketplace.setPersonal([...held, address])
      const added = read.find((feed) => feed.address === address)
      if (added?.reachable !== true) {
        yield* marketplace.setPersonal(held)
        return yield* new PersonalMarketplaceError({
          code: "unreachable",
          message:
            added?.error ?? `The marketplace at ${address} could not be read.`,
        })
      }
      const addedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* updateAccountSettings({
        personId: input.personId,
        change: (settings) => ({
          ...settings,
          marketplaces: [
            ...(settings.marketplaces ?? []).filter(
              (entry) => entry.address !== address,
            ),
            { address, addedAt },
          ],
        }),
      })
      return yield* Effect.void
    }
    const { id } = input.command
    const removed = (yield* marketplace.feeds).find(
      (feed) => feed.personal && feed.id === id,
    )
    if (removed === undefined)
      return yield* new PersonalMarketplaceError({
        code: "not_found",
        message: `This Gateway reads no marketplace ${id} of yours.`,
      })
    yield* updateAccountSettings({
      personId: input.personId,
      change: (settings) => ({
        ...settings,
        marketplaces: settings.marketplaces?.filter(
          (entry) => entry.address !== removed.address,
        ),
      }),
    })
    yield* marketplace.setPersonal(yield* personalMarketplaceAddresses)
    return yield* Effect.void
  })
}
