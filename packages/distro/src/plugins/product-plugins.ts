import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import {
  borrowedFamilies,
  declaredFamilies,
  familyNamesIn,
  primaryFamily,
} from "#outer/plugins/account-families"
import {
  pluginInstallOrder,
  requirePluginRemovable,
} from "#outer/plugins/plugin-dependencies"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import {
  managedPluginDenial,
  managedPluginRequired,
} from "@outer/gate/contracts/managed-policy"
import {
  managedPluginFacts,
  offeredToSpaces,
  productPluginRole,
} from "#outer/plugins/product-plugin-role"
import { ProductPluginImages } from "#outer/plugins/plugin-image"
import { productPluginAbout } from "#outer/plugins/product-plugin-about"
import { pluginSetUpBy } from "#outer/plugins/plugin-set-up-by"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import type {
  ProductPluginDownload,
  ProductPluginLifecycleMutationResult,
  ProductPluginLifecycleProjection,
  ProductPluginLifecycleSnapshot,
  ProductPluginUpdateHistory,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  isAccountSpace,
  type SpacePluginComputer,
  type SpacePluginGrants,
  type SpacePluginPin,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { placeKey } from "@outer/gate/contracts/place"
import { UsersAuthService } from "@outer/gate"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Ref,
  Result,
  Schedule,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import {
  type ProductDistributionPlugin,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import { accountSpaceOf } from "#outer/plugins/account-space"
import {
  changeSpacePins,
  forgetPluginLoadFailures,
  retireUninstalledPlugin,
  pluginAsksPasswords,
  PluginInstallRefused,
  type PluginPinChange,
  requireProvisionsUnleased,
} from "#outer/plugins/plugin-folders"
import {
  changePersonPluginSetting,
  forgetPersonPluginChoices,
  purgePersonPluginData,
  purgePersonPluginSettings,
} from "#outer/plugins/person-plugin-settings"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import { BundleManifestSchema } from "#outer/plugins/artifact-schemas"
import { retirePluginServers } from "#outer/plugins/plugin-retirement"
import { TaskPlaces } from "#outer/execution-host/task-places"
import {
  type PluginCommandClaimed,
  refuseClaimedPluginCommands,
} from "#outer/plugins/plugin-command-claims"
import {
  readPluginUpdateHistory,
  recordPluginBuildsMoved,
} from "#outer/plugins/plugin-build-history"
import {
  outerPluginDataDeletions,
  outerPluginLineIntents,
} from "#outer/database/plugin-store-schema"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { SPACE_RULES_CHANGE_COMMAND } from "@outer/gate/contracts/journal-command-kinds"
import {
  SpacePluginComputerSchema,
  SpacePluginGrantsSchema,
} from "@outer/gate/contracts/plugin-folders"
import {
  pluginIsInstalled,
  recordPluginDataDeleted,
  recordPluginInstall,
  type PluginInstallRow,
} from "#outer/plugins/plugin-install-list"
import { moveOlderLines } from "#outer/plugins/plugin-lines-migration"
import {
  buildHex,
  NO_BUILD,
  type PluginBuildRow,
  pluginBuildTarget,
  PluginStore,
} from "#outer/plugins/plugin-store"
import type { AccountSettings } from "@outer/gate/contracts/account-settings"
import { accountSettingsForPerson } from "#outer/users/account-settings"
import { createRuntimeEvent } from "#outer/runtime/events"
import { registerPluginUserPlaces } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import { recordKnownSpacePlaces } from "#outer/execution-host/space-place-records"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spaceAdministrator, spaceStanding } from "#outer/spaces/space-standing"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { offerApps } from "#outer/plugins/offered-apps"
import { OuterUsersRepository } from "#outer/users/repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  landPluginRuntimePacks,
  productPluginProvidesPlaces,
  type RuntimePackLanding,
  runtimePackLandingServices,
} from "#outer/runtime-packs/land-runtime-packs"
import { and, eq, isNull, or } from "drizzle-orm"
import { PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION } from "@outer/gate/contracts/product-plugin-lifecycle"

export type {
  ProductPluginLifecycleMutationResult,
  ProductPluginLifecycleSnapshot,
}

const PLUGIN_DOWNLOAD_ATTEMPTS = 3
const PLUGIN_IMPORT_CONCURRENCY = 4

export type ProductPluginLifecycleActor = {
  readonly personId: string
  readonly role: "admin" | "member"
}

export type ProductPluginLifecycleCommand = {
  readonly pluginId: string
  readonly actor: ProductPluginLifecycleActor
  readonly reason: string
  readonly occurredAt: string
  readonly space?: string | undefined
  readonly computers?: ReadonlyArray<SpacePluginComputer> | undefined
  readonly setupComputers?: SpacePluginPin["setupComputers"]
  readonly grants?: SpacePluginGrants | undefined
  readonly purge?: boolean | undefined
}

export class ProductPluginLifecycleServiceError extends Data.TaggedError(
  "ProductPluginLifecycleServiceError",
)<{
  readonly code:
    | "not_found"
    | "not_installed"
    | "invalid_command"
    | "download_failed"
    | "runtime_busy"
    | "seat_busy"
    | "persistence_failed"
    | "admin_required"
    | "managed_policy"
  readonly message: string
  readonly cause?: unknown
}> {}

export type ProductPluginLifecycleServiceApi = {
  readonly hasActiveDownloads?: Effect.Effect<boolean>
  readonly initializeDefaults: (input: {
    readonly personId: string
    readonly space?: string
    readonly agentPlugins?: ReadonlyArray<string>
    readonly spacePlugins?: ReadonlyArray<string>
  }) => Effect.Effect<void, ProductPluginLifecycleServiceError>
  readonly pinRequiredPlugins: Effect.Effect<
    void,
    ProductPluginLifecycleServiceError
  >
  readonly updateBuiltIns: (input: {
    readonly onUpdating: Effect.Effect<void>
    readonly downloaded: boolean
  }) => Effect.Effect<
    {
      readonly updated: number
      readonly unplaced: number
      readonly waiting: boolean
    },
    ProductPluginLifecycleServiceError
  >
  readonly collectUnusedBuilds: Effect.Effect<void>
  readonly followInstalls: Effect.Effect<
    void,
    ProductPluginLifecycleServiceError
  >
  readonly settleQueued: Effect.Effect<
    { readonly stillQueued: boolean },
    ProductPluginLifecycleServiceError
  >
  readonly requireAgentPlugins: (
    pluginIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, ProductPluginLifecycleServiceError>
  readonly requireSpacePlugins: (
    pluginIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, ProductPluginLifecycleServiceError>
  readonly snapshot: (input?: {
    readonly personId?: string
    readonly space?: string | undefined
  }) => Effect.Effect<
    ProductPluginLifecycleSnapshot,
    ProductPluginLifecycleServiceError
  >
  readonly install: (
    input: ProductPluginLifecycleCommand,
  ) => Effect.Effect<
    ProductPluginLifecycleMutationResult,
    ProductPluginLifecycleServiceError
  >
  readonly uninstall: (
    input: ProductPluginLifecycleCommand,
  ) => Effect.Effect<
    ProductPluginLifecycleMutationResult,
    ProductPluginLifecycleServiceError
  >
  readonly setEnabled: (
    input: ProductPluginLifecycleCommand & { readonly enabled: boolean },
  ) => Effect.Effect<
    ProductPluginLifecycleMutationResult,
    ProductPluginLifecycleServiceError
  >
  readonly setSetupComputers: (input: {
    readonly personId: string
    readonly pluginId: string
    readonly setupComputers: NonNullable<SpacePluginPin["setupComputers"]>
  }) => Effect.Effect<void, ProductPluginLifecycleServiceError>
  readonly updatePlugins: (input: {
    readonly pluginIds: ReadonlyArray<string> | undefined
    readonly actor: ProductPluginLifecycleActor
    readonly occurredAt: string
  }) => Effect.Effect<
    ProductPluginLifecycleSnapshot,
    ProductPluginLifecycleServiceError
  >
  readonly updateHistory: Effect.Effect<
    ProductPluginUpdateHistory,
    ProductPluginLifecycleServiceError
  >
  readonly rollbackPlugin: (input: {
    readonly pluginId: string
    readonly actor: ProductPluginLifecycleActor
    readonly occurredAt: string
  }) => Effect.Effect<
    ProductPluginLifecycleSnapshot,
    ProductPluginLifecycleServiceError
  >
  readonly refreshMarketplaces: (input: {
    readonly personId: string
  }) => Effect.Effect<
    ProductPluginLifecycleSnapshot,
    ProductPluginLifecycleServiceError
  >
  readonly startDownloads: (input: {
    readonly pluginIds: ReadonlyArray<string>
    readonly actor: ProductPluginLifecycleActor
    readonly occurredAt: string
    readonly space?: string | undefined
    readonly computers?: ReadonlyArray<SpacePluginComputer> | undefined
  }) => Effect.Effect<
    ProductPluginLifecycleSnapshot,
    ProductPluginLifecycleServiceError
  >
}

export class ProductPluginLifecycleService extends Context.Service<
  ProductPluginLifecycleService,
  ProductPluginLifecycleServiceApi
>()("@outer/distro/ProductPluginLifecycleService") {}

const SEAT_HELD_ELSEWHERE: ReadonlySet<unknown> = new Set([
  "folder_writer_unavailable",
  "handoff_pending",
  "seat_unavailable",
])

function seatHeldElsewhere(cause: unknown, depth: number): boolean {
  if (depth >= 8) return false
  if (
    Predicate.hasProperty(cause, "code") &&
    SEAT_HELD_ELSEWHERE.has(cause.code)
  )
    return true
  return (
    Predicate.hasProperty(cause, "cause") &&
    seatHeldElsewhere(cause.cause, depth + 1)
  )
}

function failure(code: ProductPluginLifecycleServiceError["code"]) {
  return (cause: PluginInstallRefused | { readonly message: string }) =>
    new ProductPluginLifecycleServiceError({
      code: seatHeldElsewhere(cause, 0) ? "seat_busy" : code,
      message: cause.message,
      cause,
    })
}

function productPluginAsksPasswords(
  plugin: Pick<ProductDistributionPlugin, "contributions" | "pluginJson">,
) {
  if (plugin.pluginJson.privateNetwork !== undefined) return true
  return (plugin.contributions.contributes.providers ?? []).some((provider) =>
    (provider.capabilities ?? []).some(
      (capability) =>
        capability.type === "managed_mcp_server" &&
        "passwords" in capability &&
        capability.passwords === true,
    ),
  )
}

function usesAccountsOf(
  plugin: Pick<ProductDistributionPlugin, "contributions">,
  plugins: ReadonlyArray<ProductDistributionPlugin>,
) {
  const declaration = plugin.contributions.contributes.accounts
  const families =
    declaration === undefined ? [] : borrowedFamilies(declaration)
  return families.length === 0
    ? {}
    : {
        usesAccounts: families.map((family) => ({
          family,
          name: familyNamesIn(
            plugins.flatMap((candidate) => {
              const accounts = candidate.contributions.contributes.accounts
              return accounts === undefined
                ? []
                : [
                    {
                      pluginId: candidate.pluginJson.id,
                      name: candidate.pluginJson.displayName,
                      declaration: accounts,
                    },
                  ]
            }),
            family,
          ).name,
        })),
      }
}

function familyAccountOf(input: {
  readonly plugin: Pick<ProductDistributionPlugin, "contributions">
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly lines: ReadonlyArray<SpacePluginPin>
}) {
  const declaration = input.plugin.contributions.contributes.accounts
  const family = declaration === undefined ? null : primaryFamily(declaration)
  if (
    declaration === undefined ||
    family === null ||
    declaration.kinds.some((kind) => kind.providerId !== undefined)
  )
    return undefined
  const logins = new Map<string, string>()
  for (const line of input.lines) {
    const other = input.plugins.find(
      (candidate) => candidate.pluginJson.id === line.id,
    )?.contributions.contributes.accounts
    if (
      line.account !== undefined &&
      other !== undefined &&
      declaredFamilies(other).includes(family)
    )
      logins.set(line.account.toLowerCase(), line.account)
  }
  const [only] = logins.values()
  return logins.size === 1 ? only : undefined
}

function productPluginChecksum(
  plugin: Pick<ProductDistributionPlugin, "integrity">,
) {
  return `sha256:${plugin.integrity.artifactFingerprint}` as const
}

const administeredCollectiveSpaces = (
  person: ContextIdentityRef,
  slug: string,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const named = yield* database.db
      .select({ id: outerUserSpaces.id, slug: outerUserSpaces.slug })
      .from(outerUserSpaces)
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalKind, "collective"),
          or(eq(outerUserSpaces.slug, slug), eq(outerUserSpaces.id, slug)),
        ),
      )
      .all()
    const administered: Array<{ readonly id: string; readonly slug: string }> =
      []
    for (const space of named)
      if (
        (yield* spaceStanding(database, {
          spaceId: space.id,
          contextIdentityId: person.contextIdentityId,
        }))?.administers === true
      )
        administered.push(space)
    return administered
  })

type Target = {
  readonly person: ContextIdentityRef
  readonly account: { readonly id: string; readonly slug: string }
  readonly space: { readonly id: string; readonly slug: string } | null
}

type GatewayPerson = {
  readonly personId: string
  readonly admin: boolean
}

type HeldUserSpace = {
  readonly id: string
  readonly slug: string
  readonly ownerPrincipalKind: string
  readonly ownerPrincipalId: string
}

const targetSpaceId = (target: Target) => target.space?.id ?? target.account.id

const decodeLineComputers = (json: string | null) =>
  json === null
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Array(SpacePluginComputerSchema)),
        )(json),
      )

const decodeLineGrants = (json: string | null) =>
  json === null
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(
          Schema.fromJsonString(SpacePluginGrantsSchema),
        )(json),
      )

export const productPluginLifecycleServiceLayer = Layer.effect(
  ProductPluginLifecycleService,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const managedPolicies = yield* Effect.serviceOption(ManagedPolicy)
    const images = yield* ProductPluginImages
    const auth = yield* UsersAuthService
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    const downloads = yield* Ref.make(new Map<string, ProductPluginDownload>())
    const downloadLandings = new Map<string, Deferred.Deferred<boolean>>()
    const startLanding = (pluginId: string) =>
      Deferred.make<boolean>().pipe(
        Effect.tap((landing) =>
          Effect.sync(() => downloadLandings.set(pluginId, landing)),
        ),
      )
    const packLanding = yield* runtimePackLandingServices

    const landRuntimePacks = (
      pluginId: string,
      progress: (landing: RuntimePackLanding) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const plugin = distribution.plugins.find(
          (candidate) => candidate.pluginJson.id === pluginId,
        )
        if (plugin === undefined || productPluginProvidesPlaces(plugin))
          return null
        return yield* landPluginRuntimePacks({
          services: packLanding,
          plugin,
          progress,
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("plugin.runtime_packs_not_downloaded", {
            pluginId,
            cause: String(cause),
          }).pipe(Effect.as(null)),
        ),
      )
    const workers = yield* FiberSet.make<void>()
    const downloadStarts = yield* Semaphore.make(1)
    const followConverging = yield* Semaphore.make(1)
    const inFlightPlacements = new Map<string, number>()
    const trackPlacement = <A, E, R>(
      checksum: string,
      effect: Effect.Effect<A, E, R>,
    ) => {
      const hex = buildHex(checksum)
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          inFlightPlacements.set(hex, (inFlightPlacements.get(hex) ?? 0) + 1)
        }),
        () => effect,
        () =>
          Effect.sync(() => {
            const left = (inFlightPlacements.get(hex) ?? 1) - 1
            if (left <= 0) inFlightPlacements.delete(hex)
            else inFlightPlacements.set(hex, left)
          }),
      )
    }
    const pinWrites = yield* Semaphore.make(1)
    const localComputer = yield* LocalComputerIdentity
    const importSlots = yield* Semaphore.make(PLUGIN_IMPORT_CONCURRENCY)
    const store = yield* PluginStore
    const places = yield* TaskPlaces
    const services = yield* Effect.context<
      | SqliteGatewayDatabase
      | Effect.Services<ReturnType<typeof retirePluginServers>>
      | Effect.Services<ReturnType<typeof changeSpacePins>>
      | Effect.Services<ReturnType<typeof recordPluginInstall>>
      | Effect.Services<ReturnType<typeof moveOlderLines>>
      | Effect.Services<ReturnType<typeof accountSettingsForPerson>>
      | Effect.Services<ReturnType<typeof accountSpaceOf>>
      | Effect.Services<ReturnType<typeof registerPluginUserPlaces>>
      | Effect.Services<ReturnType<typeof recordKnownSpacePlaces>>
      | OuterUsersRepository
      | RuntimeSecretStoreService
    >()

    const effectiveCatalog = Effect.gen(function* () {
      const copies = yield* loadedPluginCopies.pipe(Effect.provide(services))
      const installs = yield* store.installs
      const listedIds = new Set(
        distribution.plugins.map((plugin) => plugin.pluginJson.id),
      )
      const unlistedInstalled: Array<ProductDistributionPlugin> = []
      for (const copy of copies) {
        if (
          listedIds.has(copy.pluginId) ||
          installs.get(copy.pluginId)?.installed !== true ||
          copy.bundleManifest === null
        )
          continue
        const bundleManifest = Schema.decodeUnknownOption(BundleManifestSchema)(
          copy.bundleManifest,
        )
        if (Option.isNone(bundleManifest)) continue
        listedIds.add(copy.pluginId)
        unlistedInstalled.push({
          packageName: copy.pluginId,
          isDefault: false,
          sourceRoot: copy.root,
          pluginJson: copy.artifact.manifest,
          contributions: copy.artifact.contributions,
          integrity: copy.artifact.integrity,
          bundleManifest: bundleManifest.value,
        })
      }
      return {
        catalog: [...distribution.plugins, ...unlistedInstalled],
        installs,
      }
    })

    const entryOf = (pluginId: string) =>
      effectiveCatalog.pipe(
        Effect.flatMap(({ catalog }) =>
          Effect.fromNullishOr(
            catalog.find((plugin) => plugin.pluginJson.id === pluginId),
          ),
        ),
        Effect.mapError(
          () =>
            new ProductPluginLifecycleServiceError({
              code: "not_found",
              message: `The marketplace lists no plugin ${pluginId}.`,
            }),
        ),
      )

    const targetOf = (personId: string, space: string | undefined) =>
      Effect.gen(function* () {
        const person = personRef(personId)
        const account = yield* accountSpaceOf(person).pipe(
          Effect.mapError(failure("persistence_failed")),
        )
        if (account === null)
          return yield* Effect.fail(
            new ProductPluginLifecycleServiceError({
              code: "not_found",
              message: "This person has no account Space yet.",
            }),
          )
        if (
          space === undefined ||
          space === account.slug ||
          space === account.id
        )
          return { person, account, space: null } satisfies Target
        const owned = yield* (yield* OuterSpacesRepository)
          .getUserSpace(person, space)
          .pipe(Effect.mapError(failure("persistence_failed")))
        const administered =
          owned === null
            ? yield* administeredCollectiveSpaces(person, space).pipe(
                Effect.mapError(failure("persistence_failed")),
              )
            : []
        if (administered.length > 1)
          return yield* Effect.fail(
            new ProductPluginLifecycleServiceError({
              code: "invalid_command",
              message: `This person administers several collective Spaces named ${space}.`,
            }),
          )
        const held = owned ?? administered[0]
        if (held === undefined)
          return yield* Effect.fail(
            new ProductPluginLifecycleServiceError({
              code: "not_found",
              message: `This person owns or administers no Space ${space} here.`,
            }),
          )
        return {
          person,
          account,
          space: { id: held.id, slug: held.slug },
        } satisfies Target
      }).pipe(Effect.provide(services))

    const pinsOf = (spaceId: string) =>
      Effect.gen(function* () {
        const view = yield* (yield* SpaceRulesStore)
          .current(spaceId)
          .pipe(Effect.mapError(failure("persistence_failed")))
        return new Map(view.file.plugins.map((pin) => [pin.id, pin] as const))
      }).pipe(Effect.provide(services))

    const computerHere = localComputer.current().pipe(
      Effect.map((computer) => computer.computerId),
      Effect.mapError(failure("persistence_failed")),
    )

    const isInstalled = (
      plugin: ProductDistributionPlugin,
      installs: ReadonlyMap<string, PluginInstallRow>,
    ) => pluginIsInstalled(plugin, installs.get(plugin.pluginJson.id))

    const projection = (input: {
      readonly plugin: ProductDistributionPlugin
      readonly pinned: ReadonlyMap<string, SpacePluginPin>
      readonly installs: ReadonlyMap<string, PluginInstallRow>
      readonly builds: ReadonlyMap<string, PluginBuildRow>
      readonly current: ReadonlyMap<string, ProductPluginDownload>
      readonly account: boolean
      readonly settings: AccountSettings | null
      readonly image: string | undefined
      readonly catalog?: ReadonlyArray<ProductDistributionPlugin>
    }): ProductPluginLifecycleProjection => {
      const id = input.plugin.pluginJson.id
      const pin = input.pinned.get(id)
      const installed = isInstalled(input.plugin, input.installs)
      const enabled = installed && (input.account || pin !== undefined)
      const newest = productPluginChecksum(input.plugin)
      const build = input.builds.get(id)?.checksum ?? newest
      const grants = input.account
        ? (input.settings?.plugins?.[id]?.grants ?? pin?.grants ?? {})
        : (pin?.grants ?? {})
      const projected: Types.Mutable<ProductPluginLifecycleProjection> = {
        productId: distribution.identity.id,
        pluginId: id,
        packageName: input.plugin.packageName,
        displayName: input.plugin.pluginJson.displayName,
        image: input.image,
        description: input.plugin.pluginJson.description ?? null,
        default: input.plugin.isDefault,
        role: productPluginRole(input.plugin),
        preselected: enabled,
        installed,
        enabled,
        checksum: build,
        location: input.plugin.sourceRoot,
        download: input.current.get(id) ?? null,
        asksPasswords: productPluginAsksPasswords(input.plugin),
        grants,
        ...usesAccountsOf(input.plugin, input.catalog ?? distribution.plugins),
        about: productPluginAbout(input.plugin),
      }
      if (input.plugin.marketplace !== undefined)
        projected.marketplace = input.plugin.marketplace.id
      if (
        installed &&
        input.plugin.marketplace !== undefined &&
        build !== newest
      )
        projected.update = {
          checksum: newest,
          version: input.plugin.pluginJson.version,
        }
      const previous = input.builds.get(id)?.previousChecksum
      if (
        installed &&
        input.plugin.marketplace !== undefined &&
        previous !== undefined &&
        previous !== null
      )
        projected.rollback = { checksum: previous }
      return projected
    }

    const withManagedReason = (
      plugin: ProductPluginLifecycleProjection,
      managedReason: string | undefined,
    ) => (managedReason === undefined ? plugin : { ...plugin, managedReason })

    const settingsOfPerson = (personId: string) =>
      accountSettingsForPerson(personId).pipe(
        Effect.provide(services),
        Effect.orElseSucceed((): AccountSettings | null => null),
      )

    const snapshotFor = (target: Target) =>
      Effect.gen(function* () {
        const pinned = yield* pinsOf(targetSpaceId(target))
        const current = yield* Ref.get(downloads)
        const { catalog, installs } = yield* effectiveCatalog
        const builds = yield* store.rows
        const settings = yield* settingsOfPerson(
          target.person.contextIdentityId,
        )
        const managedPolicy = yield* managedPolicyOf(target)
        const managedReasonOf = (plugin: ProductDistributionPlugin) =>
          managedPolicy === null
            ? undefined
            : (managedPluginDenial(
                managedPolicy,
                managedPluginFacts(plugin.pluginJson.id, plugin),
              ) ??
              managedPluginRequired(
                managedPolicy,
                plugin.pluginJson.id,
                plugin.pluginJson.displayName,
              ))
        const snapshot: Types.Mutable<ProductPluginLifecycleSnapshot> = {
          schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
          productId: distribution.identity.id,
          productName: distribution.identity.name,
          space: target.space?.slug ?? null,
          plugins: (yield* Effect.forEach(
            target.space === null ? catalog : catalog.filter(offeredToSpaces),
            (plugin) =>
              images.imageOf(plugin).pipe(
                Effect.map((image) =>
                  withManagedReason(
                    projection({
                      plugin,
                      pinned,
                      installs,
                      builds,
                      current,
                      account: target.space === null,
                      settings,
                      image,
                      catalog,
                    }),
                    managedReasonOf(plugin),
                  ),
                ),
              ),
            { concurrency: 8 },
          )).sort((left, right) =>
            left.displayName < right.displayName
              ? -1
              : left.displayName > right.displayName
                ? 1
                : 0,
          ),
        }
        if (distribution.marketplace !== undefined)
          snapshot.marketplaces = yield* distribution.marketplace.feeds
        return snapshot
      })

    const currentUser = (personId: string | undefined) =>
      personId === undefined
        ? auth.currentPersonId().pipe(
            Effect.mapError(
              (cause) =>
                new ProductPluginLifecycleServiceError({
                  code: "persistence_failed",
                  message: "The current person could not be read.",
                  cause,
                }),
            ),
          )
        : Effect.succeed(personId)

    const closureOf = (pluginIds: ReadonlyArray<string>) =>
      effectiveCatalog.pipe(
        Effect.flatMap(({ catalog }) => pluginInstallOrder(catalog, pluginIds)),
        Effect.mapError(failure("invalid_command")),
      )

    const placeBuilds = (
      plugins: ReadonlyArray<ProductDistributionPlugin>,
      onImport?: (input: {
        readonly pluginId: string
        readonly attempt: number
        readonly phase:
          | "preparing"
          | "verifying"
          | "copying"
          | "prepared"
          | "queued"
      }) => Effect.Effect<void>,
      wanted?: ReadonlyMap<string, string>,
    ) =>
      Effect.forEach(
        plugins,
        (plugin) =>
          Effect.gen(function* () {
            const pluginId = plugin.pluginJson.id
            let attempt = 0
            const result = yield* Effect.gen(function* () {
              attempt += 1
              if (onImport)
                yield* onImport({
                  pluginId,
                  attempt,
                  phase: plugin.developmentSourceRoot ? "preparing" : "copying",
                })
              const checksum =
                wanted?.get(pluginId) ??
                (yield* store.buildOf(pluginId)) ??
                productPluginChecksum(plugin)
              yield* trackPlacement(
                checksum,
                store.place({ pluginId, checksum }),
              ).pipe(
                Effect.mapError(failure("download_failed")),
                Effect.tap(() =>
                  onImport
                    ? onImport({ pluginId, attempt, phase: "prepared" })
                    : Effect.void,
                ),
                Effect.tapError(() =>
                  onImport
                    ? onImport({ pluginId, attempt, phase: "queued" })
                    : Effect.void,
                ),
              )
              yield* store.move({ pluginId, checksum })
              return checksum
            }).pipe(
              Semaphore.withPermit(importSlots),
              Effect.retry({
                times: onImport ? PLUGIN_DOWNLOAD_ATTEMPTS - 1 : 0,
                schedule: Schedule.exponential("500 millis"),
                while: (error) => error.code === "download_failed",
              }),
              Effect.result,
            )
            if (Result.isFailure(result))
              yield* Effect.logWarning(
                "A plugin's build could not be placed on this computer.",
                { pluginId },
                result.failure,
              )
            return [pluginId, result] as const
          }),
        { concurrency: PLUGIN_IMPORT_CONCURRENCY },
      ).pipe(Effect.map((results) => new Map(results)))

    const recordInstalled = (
      plugins: ReadonlyArray<ProductDistributionPlugin>,
      actor: ProductPluginLifecycleActor,
      wanted?: ReadonlyMap<string, string>,
    ) =>
      Effect.gen(function* () {
        if (actor.role !== "admin") return
        const installs = yield* store.installs
        const rows = yield* store.rows
        const decidedOn = yield* computerHere
        for (const plugin of plugins) {
          const pluginId = plugin.pluginJson.id
          const wantedChecksum = wanted?.get(pluginId) ?? null
          if (isInstalled(plugin, installs) && wantedChecksum === null) continue
          yield* recordPluginInstall({
            personId: actor.personId,
            change: {
              pluginId,
              installed: true,
              wantedChecksum:
                wantedChecksum ??
                (plugin.marketplace === undefined
                  ? null
                  : (rows.get(pluginId)?.checksum ?? null)),
              decidedOn,
            },
          }).pipe(
            Effect.provide(services),
            Effect.mapError(failure("persistence_failed")),
          )
        }
      })

    const placesChanged = (
      plugins: ReadonlyArray<ProductDistributionPlugin>,
      personId: string,
    ) =>
      plugins.some((plugin) => productPluginRole(plugin) === "place")
        ? registerPluginUserPlaces({ personId }).pipe(
            Effect.andThen(recordKnownSpacePlaces(personId)),
            Effect.provide(services),
            Effect.catch((cause) =>
              Effect.logWarning(
                "A person's places could not be recorded after a plugin changed; the next pass records them.",
                { personId },
                cause,
              ),
            ),
          )
        : Effect.void

    const writeSpaceLines = (
      commands: ReadonlyArray<ProductPluginLifecycleCommand>,
      target: Target,
    ) =>
      Effect.gen(function* () {
        const first = commands[0]
        if (first === undefined || target.space === null) return
        const spaceId = target.space.id
        yield* Effect.gen(function* () {
          const before = yield* pinsOf(spaceId)
          const pinned = new Map(before)
          for (const command of commands) {
            const ordered = yield* closureOf([command.pluginId])
            const computers =
              command.computers ?? pinned.get(command.pluginId)?.computers ?? []
            for (const required of ordered) {
              const id = required.pluginJson.id
              const held = pinned.get(id)
              if (id !== command.pluginId && held !== undefined) {
                if ((held.computers?.length ?? 0) > 0)
                  pinned.set(id, {
                    ...held,
                    computers:
                      computers.length === 0
                        ? []
                        : [
                            ...new Map(
                              [...(held.computers ?? []), ...computers].map(
                                (computer) => [
                                  JSON.stringify(computer),
                                  computer,
                                ],
                              ),
                            ).values(),
                          ],
                  })
                continue
              }
              const line: Types.Mutable<SpacePluginPin> =
                held === undefined ? { id } : { ...held }
              if (held === undefined) {
                const account = familyAccountOf({
                  plugin: required,
                  plugins: distribution.plugins,
                  lines: [...pinned.values()],
                })
                if (account !== undefined) line.account = account
              }
              if (computers.length > 0) line.computers = computers
              else delete line.computers
              if (id === command.pluginId && command.grants !== undefined) {
                if (Object.keys(command.grants).length > 0)
                  line.grants = command.grants
                else delete line.grants
              }
              pinned.set(id, line)
            }
          }
          const changes: PluginPinChange[] = [...pinned.values()]
            .filter(
              (pin) =>
                JSON.stringify(pin) !== JSON.stringify(before.get(pin.id)),
            )
            .map((pin) => ({ kind: "pin", pin }))
          if (changes.length === 0) return
          yield* changeSpacePins({
            personId: first.actor.personId,
            spaceId,
            changes,
          }).pipe(
            Effect.provide(services),
            Effect.mapError(failure("persistence_failed")),
          )
          yield* Effect.forEach(
            changes,
            (change) =>
              change.kind === "pin"
                ? forgetPluginLoadFailures(change.pin.id)
                : Effect.void,
            { discard: true },
          ).pipe(Effect.provide(services))
        }).pipe(Semaphore.withPermit(pinWrites))
      })

    const writePersonSettings = (command: ProductPluginLifecycleCommand) => {
      const { computers, grants, setupComputers } = command
      if (
        computers === undefined &&
        grants === undefined &&
        setupComputers === undefined
      )
        return Effect.void
      return changePersonPluginSetting({
        personId: command.actor.personId,
        pluginId: command.pluginId,
        change: (setting) => {
          const next: Types.Mutable<typeof setting> = { ...setting }
          if ((computers?.length ?? 0) > 0) next.computers = computers
          if (grants !== undefined) next.grants = grants
          if (setupComputers !== undefined) next.setupComputers = setupComputers
          return next
        },
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      )
    }

    const installAndUse = (
      command: ProductPluginLifecycleCommand,
      target: Target,
    ) =>
      Effect.gen(function* () {
        const ordered = yield* closureOf([command.pluginId])
        yield* refuseClaimedPluginCommands({
          personId: command.actor.personId,
          plugins: ordered.map((plugin) => ({
            pluginId: plugin.pluginJson.id,
            displayName: plugin.pluginJson.displayName ?? plugin.pluginJson.id,
            providers: plugin.contributions.contributes.providers,
          })),
        }).pipe(
          Effect.provide(services),
          Effect.mapError(
            (claimed: PluginCommandClaimed) =>
              new ProductPluginLifecycleServiceError({
                code: "invalid_command",
                message: claimed.message,
                cause: claimed,
              }),
          ),
        )
        const placed = yield* placeBuilds(ordered)
        for (const [, outcome] of placed)
          if (Result.isFailure(outcome)) return yield* outcome.failure
        yield* recordInstalled(ordered, command.actor)
        if (target.space === null) yield* writePersonSettings(command)
        yield* writeSpaceLines([command], target)
        yield* placesChanged(ordered, command.actor.personId)
        return yield* entryOf(command.pluginId)
      })

    const retired = (
      pluginId: string,
      from: Parameters<typeof retirePluginServers>[0]["from"],
    ) =>
      retirePluginServers({ places, pluginId, from }).pipe(
        Effect.provide(services),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A plugin's place servers could not all be told it was retired.",
                { pluginId, cause: Cause.pretty(cause) },
              ),
        ),
      )

    const removeLine = (
      command: ProductPluginLifecycleCommand,
      target: Target,
    ) =>
      Effect.gen(function* () {
        const spaceId = targetSpaceId(target)
        const pinned = yield* pinsOf(spaceId)
        const listed = distribution.plugins.find(
          (plugin) => plugin.pluginJson.id === command.pluginId,
        )
        if (listed === undefined && !pinned.has(command.pluginId))
          return yield* new ProductPluginLifecycleServiceError({
            code: "not_found",
            message: `Neither the marketplace nor this Space has a plugin ${command.pluginId}.`,
          })
        const copies = yield* loadedPluginCopies.pipe(Effect.provide(services))
        const installed = [...pinned.values()]
          .map((pin) => {
            const copy = copies.find((entry) => entry.pluginId === pin.id)
            return copy === undefined
              ? distribution.plugins.find(
                  (entry) => entry.pluginJson.id === pin.id,
                )
              : { pluginJson: copy.artifact.manifest }
          })
          .filter((entry) => entry !== undefined)
        yield* requirePluginRemovable({
          pluginId: command.pluginId,
          installed,
        }).pipe(Effect.mapError(failure("invalid_command")))
        yield* requireProvisionsUnleased({
          pluginId: command.pluginId,
          spaceId,
          personId: command.actor.personId,
        }).pipe(
          Effect.provide(services),
          Effect.mapError((cause) =>
            failure(
              cause instanceof PluginInstallRefused && cause.code === "in_use"
                ? "runtime_busy"
                : "persistence_failed",
            )(cause),
          ),
        )
        if (target.space !== null)
          yield* retired(command.pluginId, {
            kind: "space",
            spaceId,
            space: target.space.slug,
            personId: command.actor.personId,
          })
        yield* changeSpacePins({
          personId: command.actor.personId,
          spaceId,
          changes: [{ kind: "unpin", pluginId: command.pluginId }],
        }).pipe(
          Effect.provide(services),
          Effect.mapError((cause) =>
            failure(
              cause instanceof PluginInstallRefused && cause.code === "in_use"
                ? "runtime_busy"
                : "persistence_failed",
            )(cause),
          ),
        )
        return { listed, pin: pinned.get(command.pluginId) }
      }).pipe(Semaphore.withPermit(pinWrites))

    const unlistedProjection = (input: {
      readonly pluginId: string
      readonly checksum: string | undefined
    }): ProductPluginLifecycleProjection => ({
      productId: distribution.identity.id,
      pluginId: input.pluginId,
      packageName: input.pluginId,
      displayName: input.pluginId,
      description: null,
      default: false,
      role: "space",
      preselected: false,
      installed: false,
      enabled: false,
      checksum: input.checksum ?? NO_BUILD,
      location: input.pluginId,
      download: null,
      asksPasswords: false,
      grants: {},
      about: { version: null, adds: [], setup: null, settings: [] },
    })

    const result = (
      action: ProductPluginLifecycleMutationResult["action"],
      target: Target,
      plugin: ProductDistributionPlugin,
    ) =>
      Effect.gen(function* () {
        return {
          schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
          action,
          plugin: projection({
            plugin,
            pinned: yield* pinsOf(targetSpaceId(target)),
            installs: yield* store.installs,
            builds: yield* store.rows,
            current: yield* Ref.get(downloads),
            account: target.space === null,
            settings: yield* settingsOfPerson(target.person.contextIdentityId),
            image: yield* images.imageOf(plugin),
          }),
          runtime: null,
        } satisfies ProductPluginLifecycleMutationResult
      })

    const LINE_CHANGE_WAITING =
      "The computer holding this Space's rules is not answering, so this change is queued. Another computer takes the rules over within about five minutes of that computer stopping, and the change lands then or when it is back."

    const lineIntents = Effect.gen(function* () {
      const { db } = yield* SqliteGatewayDatabase
      return yield* db.select().from(outerPluginLineIntents).all()
    }).pipe(
      Effect.provide(services),
      Effect.mapError(failure("persistence_failed")),
    )

    const rememberLine = (input: {
      readonly command: ProductPluginLifecycleCommand
      readonly spaceId: string
      readonly spaceSlug: string
      readonly wanted: boolean
      readonly supersedes: boolean
    }) =>
      Effect.gen(function* () {
        const { db } = yield* SqliteGatewayDatabase
        const values = {
          spaceSlug: input.spaceSlug,
          wanted: input.wanted,
          waitsForHolder: input.supersedes,
          personId: input.command.actor.personId,
          role: input.command.actor.role,
          computersJson:
            input.command.computers === undefined
              ? null
              : JSON.stringify(input.command.computers),
          grantsJson:
            input.command.grants === undefined
              ? null
              : JSON.stringify(input.command.grants),
          decidedAt: input.command.occurredAt,
        }
        yield* db
          .insert(outerPluginLineIntents)
          .values({
            spaceId: input.spaceId,
            pluginId: input.command.pluginId,
            ...values,
          })
          .onConflictDoUpdate({
            target: [
              outerPluginLineIntents.spaceId,
              outerPluginLineIntents.pluginId,
            ],
            set: values,
          })
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      )

    const forgetLine = (spaceId: string, pluginId: string) =>
      Effect.gen(function* () {
        const { db } = yield* SqliteGatewayDatabase
        yield* db
          .delete(outerPluginLineIntents)
          .where(
            and(
              eq(outerPluginLineIntents.spaceId, spaceId),
              eq(outerPluginLineIntents.pluginId, pluginId),
            ),
          )
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      )

    const noteLineChange = (input: {
      readonly command: ProductPluginLifecycleCommand
      readonly target: Target
      readonly wanted: boolean
    }) =>
      Effect.gen(function* () {
        const space = input.target.space
        if (space === null) return false
        const lines = yield* pinsOf(space.id)
        const landed = lines.has(input.command.pluginId) === input.wanted
        const held = (yield* lineIntents).find(
          (row) =>
            row.spaceId === space.id && row.pluginId === input.command.pluginId,
        )
        if (landed && held === undefined) return false
        yield* rememberLine({
          command: input.command,
          spaceId: space.id,
          spaceSlug: space.slug,
          wanted: input.wanted,
          supersedes:
            held !== undefined &&
            (held.waitsForHolder || held.wanted !== input.wanted),
        })
        return !landed
      })

    const rulesChangeOutstanding = (spaceId: string) =>
      Effect.gen(function* () {
        const { db } = yield* SqliteGatewayDatabase
        const held = yield* db
          .select({ commandId: outerCommandOutbox.commandId })
          .from(outerCommandOutbox)
          .where(
            and(
              eq(outerCommandOutbox.kind, SPACE_RULES_CHANGE_COMMAND),
              eq(outerCommandOutbox.target, spaceId),
            ),
          )
          .limit(1)
          .all()
        return held.length > 0
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      )

    const retryQueuedLines = Effect.gen(function* () {
      let held = 0
      for (const row of yield* lineIntents) {
        const settled = yield* Effect.gen(function* () {
          const target = yield* targetOf(row.personId, row.spaceSlug).pipe(
            Effect.option,
          )
          if (Option.isNone(target) || target.value.space?.id !== row.spaceId)
            return true
          const lines = yield* pinsOf(row.spaceId)
          if (lines.has(row.pluginId) === row.wanted)
            return (
              !row.waitsForHolder ||
              !(yield* rulesChangeOutstanding(row.spaceId))
            )
          const command: ProductPluginLifecycleCommand = {
            pluginId: row.pluginId,
            actor: {
              personId: row.personId,
              role: row.role === "admin" ? "admin" : "member",
            },
            reason: "A queued change to the plugins of a Space.",
            occurredAt: row.decidedAt,
            space: row.spaceSlug,
            computers: decodeLineComputers(row.computersJson),
            grants: decodeLineGrants(row.grantsJson),
          }
          yield* row.wanted
            ? writeSpaceLines([command], target.value)
            : removeLine(command, target.value)
          return false
        }).pipe(
          Effect.catch((cause) =>
            Effect.logInfo("plugin.queued_line_waits", {
              pluginId: row.pluginId,
              spaceId: row.spaceId,
              cause: cause.message,
            }).pipe(Effect.as(false)),
          ),
        )
        if (settled) yield* forgetLine(row.spaceId, row.pluginId)
        else held += 1
      }
      return held
    })

    const resultOfLine = (
      action: ProductPluginLifecycleMutationResult["action"],
      target: Target,
      plugin: ProductDistributionPlugin,
      wanted: boolean,
      command: ProductPluginLifecycleCommand,
    ) =>
      Effect.gen(function* () {
        const done = yield* result(action, target, plugin)
        const waits = yield* noteLineChange({ command, target, wanted })
        return waits ? { ...done, waiting: LINE_CHANGE_WAITING } : done
      })

    const lineRemoved = (
      action: "uninstall" | "disable",
      command: ProductPluginLifecycleCommand,
      target: Target,
    ) =>
      removeLine(command, target).pipe(
        Effect.flatMap((removed) =>
          removed.listed === undefined
            ? Effect.succeed({
                schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                action,
                plugin: unlistedProjection({
                  pluginId: command.pluginId,
                  checksum: removed.pin?.edited?.checksum,
                }),
                runtime: null,
              })
            : resultOfLine(action, target, removed.listed, false, command),
        ),
      )

    const heldSpacesOfAnyone = Effect.gen(function* () {
      const { db } = yield* SqliteGatewayDatabase
      return yield* db
        .select({
          id: outerUserSpaces.id,
          slug: outerUserSpaces.slug,
          ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
          ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
        })
        .from(outerUserSpaces)
        .all()
    }).pipe(
      Effect.provide(services),
      Effect.mapError(failure("persistence_failed")),
    )

    const spacesToWake = Effect.gen(function* () {
      const woken: Array<{ spaceId: string; personId: string }> = []
      for (const space of yield* heldSpacesOfAnyone) {
        if (isAccountSpace(space)) continue
        const personId = yield* administratorOf(space)
        if (personId !== undefined) woken.push({ spaceId: space.id, personId })
      }
      return woken
    }).pipe(
      Effect.orElseSucceed(
        (): ReadonlyArray<{ spaceId: string; personId: string }> => [],
      ),
    )

    const removeFromGateway = (
      command: ProductPluginLifecycleCommand,
      leavesSpaces: boolean,
    ) =>
      Effect.gen(function* () {
        const { catalog, installs } = yield* effectiveCatalog
        const listed = catalog.find(
          (plugin) => plugin.pluginJson.id === command.pluginId,
        )
        if (listed === undefined && !installs.has(command.pluginId))
          return yield* new ProductPluginLifecycleServiceError({
            code: "not_found",
            message: `This Outer has no plugin ${command.pluginId}.`,
          })
        const dependents = catalog.filter(
          (plugin) =>
            plugin.pluginJson.id !== command.pluginId &&
            isInstalled(plugin, installs),
        )
        yield* requirePluginRemovable({
          pluginId: command.pluginId,
          installed: dependents,
        }).pipe(Effect.mapError(failure("invalid_command")))
        yield* requireProvisionsUnleased({
          pluginId: command.pluginId,
          spaceId: null,
          personId: command.actor.personId,
        }).pipe(
          Effect.provide(services),
          Effect.mapError((cause) =>
            failure(
              cause instanceof PluginInstallRefused && cause.code === "in_use"
                ? "runtime_busy"
                : "persistence_failed",
            )(cause),
          ),
        )
        const outOfSpaces = leavesSpaces || command.purge === true
        const places = outOfSpaces
          ? yield* placesOfPlugin(command.pluginId)
          : new Set<string>()
        yield* retired(command.pluginId, {
          kind: "gateway",
          spaces: spacesToWake,
        })
        yield* recordPluginInstall({
          personId: command.actor.personId,
          change: {
            pluginId: command.pluginId,
            installed: false,
            wantedChecksum: null,
            decidedOn: yield* computerHere,
          },
        }).pipe(
          Effect.provide(services),
          Effect.mapError(failure("persistence_failed")),
        )
        yield* retireUninstalledPlugin(command.pluginId).pipe(
          Effect.provide(services),
        )
        if (outOfSpaces) yield* leaveSpaces(command, places)
        if (command.purge === true) yield* purgePlugin(command)
        return listed
      })

    const placesOfPlugin = (pluginId: string) =>
      Effect.flatMap(
        SpacePlaceAttachments,
        (attachments) => attachments.declarations,
      ).pipe(
        Effect.map(
          (declarations): ReadonlySet<string> =>
            new Set(
              [...declarations.values()].flatMap((declaration) =>
                declaration.pluginId === pluginId &&
                declaration.joined === undefined
                  ? [placeKey(declaration.placeId, declaration.host.computerId)]
                  : [],
              ),
            ),
        ),
        Effect.provide(services),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The places an uninstalled plugin offered could not be read, so its Spaces keep them attached.",
            { pluginId },
            cause,
          ).pipe(Effect.as(new Set<string>())),
        ),
      )

    const attachedAmong = (
      places: SpaceRules["places"],
      detached: ReadonlySet<string>,
    ) =>
      (places?.attached ?? []).some((attachment) =>
        detached.has(placeKey(attachment.placeId, attachment.computer)),
      )

    const leaveSpaces = (
      command: ProductPluginLifecycleCommand,
      places: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        const skills = yield* skillIdsOf(command.pluginId)
        for (const space of yield* heldSpacesOfAnyone) {
          if (isAccountSpace(space)) continue
          const view = yield* Effect.flatMap(SpaceRulesStore, (rules) =>
            rules.current(space.id),
          ).pipe(
            Effect.provide(services),
            Effect.mapError(failure("persistence_failed")),
          )
          const selected = [
            ...(view.file.policies?.skills?.enabled ?? []),
            ...(view.file.policies?.skills?.disabled ?? []),
          ]
          const pinned =
            view.file.plugins.some((pin) => pin.id === command.pluginId) ||
            skills.some((skill) => selected.includes(skill))
          if (!pinned && !attachedAmong(view.file.places, places)) continue
          const personId = yield* administratorOf(space)
          if (personId === undefined) continue
          const target = yield* targetOf(personId, space.slug)
          const policy = yield* managedPolicyOf(target)
          if (
            policy?.limits.requiredPlugins.includes(command.pluginId) === true
          )
            continue
          yield* changeSpacePins({
            personId,
            spaceId: space.id,
            changes: [
              { kind: "unpin", pluginId: command.pluginId, skills, places },
            ],
          }).pipe(
            Effect.provide(services),
            Effect.catch((cause) =>
              Effect.logWarning(
                "A removed plugin's line and places could not be cleared from a Space.",
                { pluginId: command.pluginId, spaceId: space.id },
                cause,
              ),
            ),
          )
          if (pinned)
            yield* noteLineChange({
              command: {
                ...command,
                actor: { ...command.actor, personId },
              },
              target,
              wanted: false,
            })
        }
        for (const person of yield* gatewayPeople)
          yield* forgetPersonPluginChoices({
            personId: person.personId,
            pluginId: command.pluginId,
          }).pipe(
            Effect.provide(services),
            Effect.catch((cause) =>
              Effect.logWarning(
                "Where a person had an uninstalled plugin on could not be cleared, so installing it again may turn it on there.",
                { pluginId: command.pluginId, personId: person.personId },
                cause,
              ),
            ),
          )
      })

    const purgePlugin = (command: ProductPluginLifecycleCommand) =>
      Effect.gen(function* () {
        const people = yield* gatewayPeople
        for (const person of people)
          yield* purgePersonPluginSettings({
            personId: person.personId,
            pluginId: command.pluginId,
          }).pipe(
            Effect.provide(services),
            Effect.catch((cause) =>
              Effect.logWarning(
                "A removed plugin's settings could not be cleared for a person.",
                { pluginId: command.pluginId, personId: person.personId },
                cause,
              ),
            ),
          )
        yield* recordPluginDataDeleted({
          personId: command.actor.personId,
          pluginId: command.pluginId,
          decidedOn: yield* computerHere,
        }).pipe(
          Effect.provide(services),
          Effect.mapError(failure("persistence_failed")),
        )
        yield* deleteAskedData
      })

    const skillIdsOf = (pluginId: string) =>
      Effect.gen(function* () {
        const listed = store.listed(pluginId)
        if (listed !== undefined)
          return (listed.contributions.contributes.skills ?? []).map(
            (skill) => skill.skillId,
          )
        const row = (yield* store.rows).get(pluginId)
        if (row === undefined) return []
        const artifact = yield* readPluginArtifact({
          artifactRoot: store.rootOf(row.checksum),
        }).pipe(
          Effect.provide(services),
          Effect.orElseSucceed(() => null),
        )
        return (artifact?.contributions.contributes.skills ?? []).map(
          (skill) => skill.skillId,
        )
      })

    const deleteAskedData = Effect.gen(function* () {
      const { db } = yield* SqliteGatewayDatabase
      const asked = yield* db
        .select()
        .from(outerPluginDataDeletions)
        .where(isNull(outerPluginDataDeletions.doneAt))
        .all()
      if (asked.length === 0) return false
      const users = yield* OuterUsersRepository
      const people: Array<string> = []
      for (const user of yield* users.listUsers()) {
        const personId = yield* users.personOfLogin(user.id)
        if (personId !== null) people.push(personId)
      }
      for (const row of asked) {
        yield* Effect.forEach(
          people,
          (personId) =>
            purgePersonPluginData({
              personId,
              pluginId: row.pluginId,
              before: row.decidedAt,
            }),
          { discard: true },
        )
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        yield* db
          .update(outerPluginDataDeletions)
          .set({ doneAt: at })
          .where(
            and(
              eq(outerPluginDataDeletions.pluginId, row.pluginId),
              eq(outerPluginDataDeletions.decidedAt, row.decidedAt),
            ),
          )
      }
      return false
    }).pipe(
      Effect.provide(services),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A plugin's data could not be deleted yet; the next pass tries again.",
          cause,
        ).pipe(Effect.as(true)),
      ),
    )

    const announce = (input: {
      readonly personId: string
      readonly target: Target
      readonly pluginId: string
      readonly download: ProductPluginDownload | null
    }) =>
      Option.match(bus, {
        onNone: () => Effect.void,
        onSome: (eventBus) =>
          (eventBus.publishTransient ?? eventBus.publish)(
            createRuntimeEvent({
              personId: input.personId,
              type: RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
              source: "plugin-downloads",
              ...(input.target.space === null
                ? {}
                : { spaceSlug: input.target.space.slug }),
              properties: {
                pluginId: input.pluginId,
                space: input.target.space?.slug ?? null,
                download: input.download,
              },
            }),
          ).pipe(Effect.ignore),
      })

    const setDownload = (input: {
      readonly personId: string
      readonly target: Target
      readonly pluginId: string
      readonly download: ProductPluginDownload | null
    }) =>
      Ref.update(downloads, (current) => {
        const next = new Map(current)
        if (input.download === null) next.delete(input.pluginId)
        else next.set(input.pluginId, input.download)
        return next
      }).pipe(Effect.andThen(announce(input)))

    const placeAndUse = (
      commands: ReadonlyArray<ProductPluginLifecycleCommand>,
      target: Target,
      landed: Set<string>,
      wanted?: ReadonlyMap<string, string>,
    ) =>
      Effect.gen(function* () {
        const active = new Map<string, "preparing" | "verifying" | "copying">()
        const imported = new Set<string>()
        const attempts = new Map<string, number>()
        const progressWrites = yield* Semaphore.make(1)
        const { catalog } = yield* effectiveCatalog
        const selections = yield* Effect.forEach(commands, (command) =>
          pluginInstallOrder(catalog, [command.pluginId]).pipe(
            Effect.map((ordered) => ({
              command,
              ordered,
              ids: ordered.map((plugin) => plugin.pluginJson.id),
            })),
            Effect.orDie,
          ),
        )
        const report = (
          command: ProductPluginLifecycleCommand,
          value: ProductPluginDownload | null,
        ) =>
          setDownload({
            personId: command.actor.personId,
            target,
            pluginId: command.pluginId,
            download: value,
          })
        const ordered = [
          ...new Map(
            selections.flatMap(({ ordered }) =>
              ordered.map((plugin) => [plugin.pluginJson.id, plugin] as const),
            ),
          ).values(),
        ]
        const placed = yield* placeBuilds(
          ordered,
          (progress) =>
            Effect.gen(function* () {
              if (
                progress.phase === "preparing" ||
                progress.phase === "verifying" ||
                progress.phase === "copying"
              )
                active.set(progress.pluginId, progress.phase)
              else active.delete(progress.pluginId)
              if (progress.phase === "prepared") imported.add(progress.pluginId)
              for (const { command, ids } of selections) {
                if (!ids.includes(progress.pluginId)) continue
                const attempt = Math.max(
                  attempts.get(command.pluginId) ?? 1,
                  progress.attempt,
                )
                attempts.set(command.pluginId, attempt)
                const installingPluginId = ids.find((id) => active.has(id))
                const prepared = ids.every((id) => imported.has(id))
                yield* report(command, {
                  state: "downloading",
                  ...(installingPluginId === undefined
                    ? {}
                    : { installingPluginId }),
                  phase: installingPluginId
                    ? active.get(installingPluginId)
                    : prepared
                      ? "prepared"
                      : "queued",
                  prepared,
                  attempts: attempt,
                  retryOffered: false,
                  message: null,
                })
              }
            }).pipe(Semaphore.withPermit(progressWrites)),
          wanted,
        )
        const succeeded: Array<ProductPluginLifecycleCommand> = []
        for (const { command, ids, ordered: closure } of selections) {
          const failed = ids
            .map((id) => placed.get(id))
            .find(
              (outcome) => outcome !== undefined && Result.isFailure(outcome),
            )
          if (failed !== undefined && Result.isFailure(failed)) {
            yield* report(command, {
              state: "failed",
              attempts: attempts.get(command.pluginId) ?? 1,
              retryOffered: true,
              message: failed.failure.message,
            })
            yield* Effect.logWarning("plugin.download_failed", {
              pluginId: command.pluginId,
              space: target.space?.slug ?? null,
              message: failed.failure.message,
            })
            continue
          }
          const recorded = yield* Effect.gen(function* () {
            yield* report(command, {
              state: "downloading",
              phase: "configuring",
              prepared: true,
              attempts: attempts.get(command.pluginId) ?? 1,
              retryOffered: false,
              message: "Applying plugin settings…",
            })
            yield* recordInstalled(closure, command.actor, wanted)
            if (target.space === null) yield* writePersonSettings(command)
            return true
          }).pipe(
            Effect.catch((cause) =>
              report(command, {
                state: "failed",
                attempts: attempts.get(command.pluginId) ?? 1,
                retryOffered: true,
                message: cause.message,
              }).pipe(Effect.as(false)),
            ),
          )
          if (recorded) succeeded.push(command)
        }
        const lines = yield* writeSpaceLines(succeeded, target).pipe(
          Effect.result,
        )
        for (const command of succeeded) {
          if (Result.isFailure(lines)) {
            yield* report(command, {
              state: "failed",
              attempts: attempts.get(command.pluginId) ?? 1,
              retryOffered: true,
              message: lines.failure.message,
            })
            continue
          }
          const failed = yield* landRuntimePacks(
            command.pluginId,
            (runtimePack) =>
              report(command, {
                state: "downloading",
                phase: "configuring",
                prepared: true,
                runtimePack,
                attempts: attempts.get(command.pluginId) ?? 1,
                retryOffered: false,
                message: null,
              }),
          )
          if (failed === null) landed.add(command.pluginId)
          yield* report(
            command,
            failed === null
              ? null
              : {
                  state: "failed",
                  attempts: attempts.get(command.pluginId) ?? 1,
                  retryOffered: true,
                  message: failed,
                },
          )
        }
        yield* placesChanged(ordered, commands[0]?.actor.personId ?? "")
      })

    const download = (
      commands: ReadonlyArray<ProductPluginLifecycleCommand>,
      target: Target,
      wanted?: ReadonlyMap<string, string>,
    ) =>
      Effect.suspend(() => {
        const landed = new Set<string>()
        const landings = commands.flatMap((command) => {
          const landing = downloadLandings.get(command.pluginId)
          return landing === undefined
            ? []
            : [{ pluginId: command.pluginId, landing }]
        })
        const finishLandings = Effect.forEach(
          landings,
          ({ pluginId, landing }) =>
            Deferred.succeed(landing, landed.has(pluginId)).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (downloadLandings.get(pluginId) === landing)
                    downloadLandings.delete(pluginId)
                }),
              ),
            ),
          { discard: true },
        )
        return placeAndUse(commands, target, landed, wanted).pipe(
          Effect.ensuring(finishLandings),
        )
      })

    const useAfterLanding = (
      command: ProductPluginLifecycleCommand,
      target: Target,
      landing: Deferred.Deferred<boolean>,
    ) =>
      Effect.gen(function* () {
        if (!(yield* Deferred.await(landing))) return
        yield* writeSpaceLines([command], target)
        yield* announce({
          personId: command.actor.personId,
          target,
          pluginId: command.pluginId,
          download: null,
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("plugin.space_line_not_written", {
            pluginId: command.pluginId,
            space: target.space?.slug ?? null,
            message: cause.message,
          }),
        ),
      )

    const managedPolicyOf = (target: Target) =>
      Option.isNone(managedPolicies)
        ? Effect.succeed(null)
        : managedPolicies.value
            .forSpaceId(targetSpaceId(target))
            .pipe(Effect.map(({ policy }) => policy))

    const refuseManagedPlugin = (
      pluginId: string,
      target: Target,
      adding: boolean,
    ) =>
      Effect.gen(function* () {
        const policy = yield* managedPolicyOf(target)
        if (policy === null) return yield* Effect.void
        const listed = distribution.plugins.find(
          (plugin) => plugin.pluginJson.id === pluginId,
        )
        const message = adding
          ? managedPluginDenial(policy, managedPluginFacts(pluginId, listed))
          : managedPluginRequired(
              policy,
              pluginId,
              listed?.pluginJson.displayName ?? pluginId,
            )
        return message === undefined
          ? yield* Effect.void
          : yield* new ProductPluginLifecycleServiceError({
              code: "managed_policy",
              message,
            })
      })

    const memberMay = (
      command: ProductPluginLifecycleCommand,
      target: Target,
      adding: boolean,
    ) =>
      Effect.gen(function* () {
        yield* refuseManagedPlugin(command.pluginId, target, adding)
        if (adding) {
          for (const dep of yield* closureOf([command.pluginId])) {
            if (dep.pluginJson.id !== command.pluginId) {
              yield* refuseManagedPlugin(dep.pluginJson.id, target, true)
            }
          }
        }
        if (command.actor.role === "admin") return yield* Effect.void
        const refused = (message: string) =>
          Effect.fail(
            new ProductPluginLifecycleServiceError({
              code: "admin_required",
              message,
            }),
          )
        if (target.space === null)
          return yield* refused(
            "Only an admin installs or removes plugins on this Outer.",
          )
        if (!adding) return yield* Effect.void
        const ordered = yield* closureOf([command.pluginId])
        const installs = yield* store.installs
        const missing = ordered.find(
          (entry) =>
            entry.marketplace !== undefined &&
            (!isInstalled(entry, installs) ||
              productPluginRole(entry) === "place"),
        )
        if (missing !== undefined)
          return yield* refused(
            `${missing.pluginJson.displayName} is not installed on this Outer yet; an admin installs it first.`,
          )
        return yield* Effect.void
      })

    const targetFor = (
      command: ProductPluginLifecycleCommand,
      adding: boolean,
    ) =>
      Effect.gen(function* () {
        const target = yield* targetOf(command.actor.personId, command.space)
        yield* memberMay(command, target, adding)
        return target
      })

    const administratorOf = (space: HeldUserSpace) =>
      Effect.gen(function* () {
        return yield* spaceAdministrator(yield* SqliteGatewayDatabase, {
          kind: space.ownerPrincipalKind,
          id: space.ownerPrincipalId,
        })
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      )

    const startsIn = (input: {
      readonly plugin: ProductDistributionPlugin
      readonly installs: ReadonlyMap<string, PluginInstallRow>
      readonly agentPlugins: ReadonlySet<string>
      readonly spacePlugins: ReadonlySet<string> | undefined
    }) => {
      const id = input.plugin.pluginJson.id
      const role = productPluginRole(input.plugin)
      if (role === "agent" && input.agentPlugins.has(id)) return true
      if (role === "space" && input.spacePlugins !== undefined)
        return input.spacePlugins.has(id)
      return input.plugin.isDefault && isInstalled(input.plugin, input.installs)
    }

    const startCommand = (input: {
      readonly pluginId: string
      readonly personId: string
      readonly reason: string
      readonly role?: ProductPluginLifecycleActor["role"]
    }): ProductPluginLifecycleCommand => ({
      pluginId: input.pluginId,
      actor: { personId: input.personId, role: input.role ?? "admin" },
      reason: input.reason,
      occurredAt: new Date().toISOString(),
    })

    const pinRequiredIn = (space: HeldUserSpace) =>
      Effect.gen(function* () {
        if (Option.isNone(managedPolicies)) return
        const { policy } = yield* managedPolicies.value.forSpaceId(space.id)
        const required = policy?.limits.requiredPlugins ?? []
        if (required.length === 0) return
        const personId = yield* administratorOf(space)
        if (personId === undefined) return
        const target = yield* targetOf(personId, space.slug)
        const pinned = yield* pinsOf(space.id)
        const commands = required
          .filter(
            (pluginId) =>
              !pinned.has(pluginId) &&
              distribution.plugins.some(
                (plugin) => plugin.pluginJson.id === pluginId,
              ),
          )
          .map((pluginId) =>
            startCommand({
              pluginId,
              personId,
              reason: "A managed policy requires this plugin.",
            }),
          )
        if (commands.length === 0) return
        yield* writeSpaceLines(commands, target).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A plugin a managed policy requires could not be turned on.",
              { spaceId: space.id },
              cause,
            ),
          ),
        )
      })

    const pinRequiredPlugins = Effect.gen(function* () {
      yield* Effect.forEach(
        (yield* heldSpacesOfAnyone).filter((space) => !isAccountSpace(space)),
        pinRequiredIn,
        { discard: true },
      )
    })

    const gatewayPeople = Effect.gen(function* () {
      const users = yield* OuterUsersRepository
      const people: Array<GatewayPerson> = []
      for (const user of yield* users.listUsers()) {
        if (user.status !== "active") continue
        const personId = yield* users.personOfLogin(user.id)
        if (personId !== null)
          people.push({ personId, admin: user.role === "admin" })
      }
      return people
    }).pipe(
      Effect.provide(services),
      Effect.mapError(failure("persistence_failed")),
    )

    const spaceLineIds = Effect.gen(function* () {
      const ids = new Set<string>()
      for (const space of yield* heldSpacesOfAnyone) {
        if (isAccountSpace(space)) continue
        const lines = yield* pinsOf(space.id).pipe(
          Effect.orElseSucceed(
            (): ReadonlyMap<string, SpacePluginPin> => new Map(),
          ),
        )
        for (const [id, line] of lines)
          if (line.edited === undefined) ids.add(id)
      }
      return ids
    })

    const editedChecksums = Effect.gen(function* () {
      const checksums = new Set<string>()
      for (const space of yield* heldSpacesOfAnyone) {
        const lines = yield* pinsOf(space.id).pipe(
          Effect.orElseSucceed(
            (): ReadonlyMap<string, SpacePluginPin> => new Map(),
          ),
        )
        for (const line of lines.values()) {
          if (line.edited !== undefined) checksums.add(line.edited.checksum)
          if (line.checksum !== undefined) checksums.add(line.checksum)
        }
      }
      return checksums
    })

    const recordUpdatePass = (before: ReadonlyMap<string, PluginBuildRow>) =>
      Effect.gen(function* () {
        yield* recordPluginBuildsMoved({ before, after: yield* store.rows })
      }).pipe(
        Effect.provide(services),
        Effect.catch((cause) =>
          Effect.logWarning(
            "An update pass's moved builds could not be recorded.",
            cause,
          ),
        ),
      )

    const convergeBuilds = (input: {
      readonly onUpdating: Effect.Effect<void>
      readonly downloaded: boolean
    }) =>
      Effect.gen(function* () {
        const installs = yield* store.installs
        const rows = yield* store.rows
        const needed = new Set([
          ...distribution.plugins
            .filter((plugin) => isInstalled(plugin, installs))
            .map((plugin) => plugin.pluginJson.id),
          ...[...installs.values()]
            .filter((row) => row.installed)
            .map((row) => row.pluginId),
          ...[...(yield* spaceLineIds)].filter(
            (pluginId) => installs.get(pluginId)?.installed !== false,
          ),
        ])
        const moved: Array<{ readonly pluginId: string; readonly to: string }> =
          []
        for (const pluginId of needed) {
          const to = pluginBuildTarget({
            listed: store.listed(pluginId),
            install: installs.get(pluginId),
            row: rows.get(pluginId),
            appMoved: input.downloaded,
          })
          if (to !== null && rows.get(pluginId)?.checksum !== to)
            moved.push({ pluginId, to })
        }
        if (moved.length > 0) yield* input.onUpdating
        const outcomes = yield* Effect.forEach(
          moved,
          ({ pluginId, to }) => {
            const install = installs.get(pluginId)
            const decision =
              !input.downloaded && install?.wantedChecksum === to
                ? { decisionAt: install.decidedAt }
                : {}
            return trackPlacement(
              to,
              store.place({ pluginId, checksum: to }),
            ).pipe(
              Effect.andThen(
                store.move({ pluginId, checksum: to, ...decision }),
              ),
              Effect.as(true),
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A plugin's build could not be placed on this computer.",
                  { pluginId, checksum: to, message: cause.message },
                ).pipe(Effect.as(false)),
              ),
              Semaphore.withPermit(importSlots),
            )
          },
          { concurrency: PLUGIN_IMPORT_CONCURRENCY },
        )
        yield* clearGrantsNoLongerAsked(
          moved.map((move) => move.pluginId),
          rows,
        )
        yield* recordUpdatePass(rows)
        const places = moved.flatMap(({ pluginId }) => {
          const plugin = store.listed(pluginId)
          return plugin === undefined ? [] : [plugin]
        })
        for (const person of yield* gatewayPeople)
          yield* placesChanged(places, person.personId)
        const updated = outcomes.filter(Boolean).length
        return { updated, unplaced: outcomes.length - updated }
      })

    const clearGrantsNoLongerAsked = (
      pluginIds: ReadonlyArray<string>,
      before: ReadonlyMap<string, PluginBuildRow>,
    ) =>
      Effect.gen(function* () {
        if (pluginIds.length === 0) return
        const copies = yield* loadedPluginCopies.pipe(Effect.provide(services))
        const stoppedAsking = pluginIds.filter((pluginId) => {
          const listed = store.listed(pluginId)
          const was = copies.find(
            (copy) =>
              copy.pluginId === pluginId &&
              copy.checksum === before.get(pluginId)?.checksum,
          )
          return (
            listed !== undefined &&
            was !== undefined &&
            pluginAsksPasswords(was.artifact) &&
            !productPluginAsksPasswords(listed)
          )
        })
        if (stoppedAsking.length === 0) return
        for (const space of yield* heldSpacesOfAnyone) {
          if (isAccountSpace(space)) continue
          const lines = yield* pinsOf(space.id)
          const changes = stoppedAsking.flatMap(
            (pluginId): PluginPinChange[] => {
              const line = lines.get(pluginId)
              if (line?.grants?.passwords !== true) return []
              const { grants: _grants, ...rest } = line
              return [{ kind: "pin", pin: rest }]
            },
          )
          if (changes.length === 0) continue
          const personId = yield* administratorOf(space)
          if (personId === undefined) continue
          yield* changeSpacePins({
            personId,
            spaceId: space.id,
            changes,
          }).pipe(Effect.provide(services))
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A grant a plugin no longer asks for could not be cleared.",
            cause,
          ),
        ),
      )

    const collectUnusedBuilds = Effect.gen(function* () {
      const rows = yield* store.rows
      const installs = yield* store.installs
      const retain = new Set<string>(inFlightPlacements.keys())
      for (const row of rows.values()) {
        retain.add(buildHex(row.checksum))
        if (row.previousChecksum !== null)
          retain.add(buildHex(row.previousChecksum))
      }
      for (const install of installs.values())
        if (install.wantedChecksum !== null)
          retain.add(buildHex(install.wantedChecksum))
      for (const plugin of distribution.plugins)
        retain.add(plugin.integrity.artifactFingerprint)
      for (const checksum of yield* editedChecksums)
        retain.add(buildHex(checksum))
      for (const copy of yield* loadedPluginCopies.pipe(
        Effect.provide(services),
      ))
        retain.add(copy.fingerprint)
      yield* store.collect({ retain })
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("plugin.builds_not_collected", cause),
      ),
    )

    const lifecycle = ProductPluginLifecycleService.of({
      pinRequiredPlugins: pinRequiredPlugins.pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
        Semaphore.withPermit(downloadStarts),
      ),
      updateBuiltIns: (input) =>
        Effect.gen(function* () {
          const { updated, unplaced } = yield* convergeBuilds(input)
          const waiting = yield* moveOlderLines({
            people: yield* gatewayPeople,
          }).pipe(Effect.provide(services))
          yield* pinRequiredPlugins
          yield* deleteAskedData
          return { updated, unplaced, waiting }
        }).pipe(
          Effect.provide(services),
          Effect.mapError(failure("persistence_failed")),
          Semaphore.withPermit(downloadStarts),
        ),
      collectUnusedBuilds: collectUnusedBuilds.pipe(
        Effect.provide(services),
        Semaphore.withPermit(downloadStarts),
      ),
      followInstalls: Effect.gen(function* () {
        yield* convergeBuilds({
          downloaded: false,
          onUpdating: Effect.void,
        })
        yield* deleteAskedData
      }).pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
        Semaphore.withPermit(followConverging),
      ),
      settleQueued: Effect.gen(function* () {
        const linesHeld = yield* retryQueuedLines
        const deletionsLeft = yield* deleteAskedData
        return { stillQueued: linesHeld > 0 || deletionsLeft }
      }),
      initializeDefaults: (input) =>
        Effect.gen(function* () {
          const target = yield* targetOf(input.personId, input.space)
          if (target.space === null) return yield* Effect.void
          const pinned = yield* pinsOf(target.space.id)
          const installs = yield* store.installs
          const agentPlugins = new Set(input.agentPlugins ?? [])
          const spacePlugins =
            input.spacePlugins === undefined
              ? undefined
              : new Set(input.spacePlugins)
          const people = yield* gatewayPeople
          const member = people.some(
            (person) => person.personId === input.personId && !person.admin,
          )
          const policy = yield* managedPolicyOf(target)
          const chosen = distribution.plugins.filter(
            (plugin) =>
              ((offeredToSpaces(plugin) &&
                startsIn({
                  plugin,
                  installs,
                  agentPlugins,
                  spacePlugins,
                })) ||
                policy?.limits.requiredPlugins.includes(
                  plugin.pluginJson.id,
                ) === true) &&
              (policy === null ||
                managedPluginDenial(
                  policy,
                  managedPluginFacts(plugin.pluginJson.id, plugin),
                ) === undefined) &&
              !pinned.has(plugin.pluginJson.id) &&
              !(
                member &&
                plugin.marketplace !== undefined &&
                !isInstalled(plugin, installs)
              ),
          )
          const commands = chosen.map((plugin) =>
            startCommand({
              pluginId: plugin.pluginJson.id,
              personId: input.personId,
              reason: "Initialized from the bundled product defaults.",
              role: member ? "member" : "admin",
            }),
          )
          const ordered = yield* closureOf(
            commands.map((command) => command.pluginId),
          )
          const missing = ordered.filter(
            (plugin) => !isInstalled(plugin, installs),
          )
          const placed = yield* placeBuilds(missing)
          for (const [, outcome] of placed)
            if (Result.isFailure(outcome)) return yield* outcome.failure
          if (!member)
            yield* recordInstalled(missing, {
              personId: input.personId,
              role: "admin",
            })
          return yield* writeSpaceLines(commands, target)
        }).pipe(Semaphore.withPermit(downloadStarts)),
      requireAgentPlugins: (pluginIds) =>
        Effect.forEach(
          pluginIds,
          (pluginId) =>
            distribution.plugins.some(
              (plugin) =>
                plugin.pluginJson.id === pluginId &&
                productPluginRole(plugin) === "agent",
            )
              ? Effect.void
              : Effect.fail(
                  new ProductPluginLifecycleServiceError({
                    code: "invalid_command",
                    message: `${pluginId} is not a plugin this product offers that provides a harness or a model provider, so the Space was not made.`,
                  }),
                ),
          { discard: true },
        ),
      requireSpacePlugins: (pluginIds) =>
        Effect.forEach(
          pluginIds,
          (pluginId) =>
            distribution.plugins.some(
              (plugin) =>
                plugin.pluginJson.id === pluginId &&
                productPluginRole(plugin) === "space",
            )
              ? Effect.void
              : Effect.fail(
                  new ProductPluginLifecycleServiceError({
                    code: "invalid_command",
                    message: `${pluginId} is not a Space plugin this product offers, so the Space was not made.`,
                  }),
                ),
          { discard: true },
        ),
      hasActiveDownloads: Ref.get(downloads).pipe(
        Effect.map((current) =>
          [...current.values()].some(
            (download) => download.state === "downloading",
          ),
        ),
      ),
      snapshot: (input = {}) =>
        currentUser(input.personId).pipe(
          Effect.flatMap((personId) => targetOf(personId, input.space)),
          Effect.flatMap(snapshotFor),
        ),
      install: (command) =>
        Effect.gen(function* () {
          const target = yield* targetFor(command, true)
          const installed = yield* installAndUse(command, target)
          const declaresPacks =
            (installed.pluginJson.runtimePacks ?? []).length > 0
          if (declaresPacks) {
            const report = (download: ProductPluginDownload | null) =>
              setDownload({
                personId: command.actor.personId,
                target,
                pluginId: command.pluginId,
                download,
              })
            yield* report({
              state: "downloading",
              phase: "configuring",
              prepared: true,
              attempts: 1,
              retryOffered: false,
              message: null,
            })
            yield* FiberSet.run(
              workers,
              landRuntimePacks(command.pluginId, (runtimePack) =>
                report({
                  state: "downloading",
                  phase: "configuring",
                  prepared: true,
                  runtimePack,
                  attempts: 1,
                  retryOffered: false,
                  message: null,
                }),
              ).pipe(
                Effect.flatMap((failed) =>
                  report(
                    failed === null
                      ? null
                      : {
                          state: "failed",
                          attempts: 1,
                          retryOffered: true,
                          message: failed,
                        },
                  ),
                ),
              ),
            )
          }
          return yield* resultOfLine(
            "install",
            target,
            installed,
            true,
            command,
          )
        }),
      uninstall: (command) =>
        Effect.gen(function* () {
          const target = yield* targetFor(command, false)
          if (target.space !== null)
            return yield* lineRemoved("uninstall", command, target)
          const listed = yield* removeFromGateway(command, true)
          return listed === undefined
            ? {
                schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                action: "uninstall" as const,
                plugin: unlistedProjection({
                  pluginId: command.pluginId,
                  checksum: undefined,
                }),
                runtime: null,
              }
            : yield* result("uninstall", target, listed)
        }),
      setEnabled: (command) =>
        Effect.gen(function* () {
          const target = yield* targetFor(command, command.enabled)
          if (!command.enabled) {
            if (target.space !== null)
              return yield* lineRemoved("disable", command, target)
            const listed = yield* removeFromGateway(command, false)
            return listed === undefined
              ? {
                  schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                  action: "disable" as const,
                  plugin: unlistedProjection({
                    pluginId: command.pluginId,
                    checksum: undefined,
                  }),
                  runtime: null,
                }
              : yield* result("disable", target, listed)
          }
          if (target.space !== null) {
            const listed = distribution.plugins.find(
              (plugin) => plugin.pluginJson.id === command.pluginId,
            )
            if (
              listed !== undefined &&
              productPluginRole(listed) !== "agent" &&
              !isInstalled(listed, yield* store.installs)
            )
              return yield* new ProductPluginLifecycleServiceError({
                code: "not_installed",
                message: `${listed.pluginJson.displayName ?? command.pluginId} is not installed. Install it from Plugins, then turn it on in this Space.`,
              })
          }
          const installed = yield* installAndUse(command, target)
          return yield* resultOfLine("enable", target, installed, true, command)
        }),
      setSetupComputers: (input) =>
        Effect.gen(function* () {
          const installs = yield* store.installs
          const plugin = store.listed(input.pluginId)
          if (!pluginIsInstalled(plugin, installs.get(input.pluginId)))
            return yield* new ProductPluginLifecycleServiceError({
              code: "not_installed",
              message: `${input.pluginId} is not installed on this Outer.`,
            })
          yield* changePersonPluginSetting({
            personId: input.personId,
            pluginId: input.pluginId,
            change: (setting) => ({
              ...setting,
              setupComputers: input.setupComputers,
            }),
          }).pipe(
            Effect.provide(services),
            Effect.mapError(failure("persistence_failed")),
          )
          return yield* Effect.void
        }),
      updatePlugins: (input) =>
        Effect.gen(function* () {
          if (input.actor.role !== "admin")
            return yield* new ProductPluginLifecycleServiceError({
              code: "admin_required",
              message: "Only an admin updates plugins on this Outer.",
            })
          const account = yield* targetOf(input.actor.personId, undefined)
          const wanted =
            input.pluginIds === undefined ? undefined : new Set(input.pluginIds)
          const before = yield* store.rows
          const started = yield* Effect.gen(function* () {
            const current = yield* Ref.get(downloads)
            const installs = yield* store.installs
            const rows = yield* store.rows
            const commands: Array<ProductPluginLifecycleCommand> = []
            for (const plugin of distribution.plugins) {
              const pluginId = plugin.pluginJson.id
              if (
                plugin.marketplace === undefined ||
                !isInstalled(plugin, installs) ||
                rows.get(pluginId)?.checksum ===
                  productPluginChecksum(plugin) ||
                (wanted !== undefined && !wanted.has(pluginId)) ||
                current.get(pluginId)?.state === "downloading"
              )
                continue
              commands.push({
                pluginId,
                actor: input.actor,
                reason: "Updated to the newest build the marketplace lists.",
                occurredAt: input.occurredAt,
              })
              yield* startLanding(pluginId)
              yield* setDownload({
                personId: input.actor.personId,
                target: account,
                pluginId,
                download: {
                  state: "downloading",
                  phase: "queued",
                  prepared: false,
                  attempts: 1,
                  retryOffered: false,
                  message: null,
                },
              })
            }
            return commands
          }).pipe(Semaphore.withPermit(downloadStarts))
          if (started.length > 0)
            yield* download(
              started,
              account,
              new Map(
                started.flatMap((command) => {
                  const plugin = store.listed(command.pluginId)
                  return plugin === undefined
                    ? []
                    : [
                        [
                          command.pluginId,
                          productPluginChecksum(plugin),
                        ] as const,
                      ]
                }),
              ),
            )
          yield* recordUpdatePass(before)
          return yield* snapshotFor(account)
        }),
      updateHistory: readPluginUpdateHistory.pipe(
        Effect.provide(services),
        Effect.mapError(failure("persistence_failed")),
      ),
      rollbackPlugin: (input) =>
        Effect.gen(function* () {
          if (input.actor.role !== "admin")
            return yield* new ProductPluginLifecycleServiceError({
              code: "admin_required",
              message: "Only an admin rolls back plugins on this Outer.",
            })
          const account = yield* targetOf(input.actor.personId, undefined)
          const row = (yield* store.rows).get(input.pluginId)
          const plugin = store.listed(input.pluginId)
          if (
            plugin?.marketplace === undefined ||
            row === undefined ||
            row.previousChecksum === null
          )
            return yield* new ProductPluginLifecycleServiceError({
              code: "invalid_command",
              message: `${input.pluginId} has no earlier build to go back to on this computer.`,
            })
          const checksum = row.previousChecksum
          yield* store
            .place({ pluginId: input.pluginId, checksum })
            .pipe(Effect.mapError(failure("download_failed")))
          yield* recordPluginInstall({
            personId: input.actor.personId,
            change: {
              pluginId: input.pluginId,
              installed: true,
              wantedChecksum: checksum,
              decidedOn: yield* computerHere,
            },
          }).pipe(
            Effect.provide(services),
            Effect.mapError(failure("persistence_failed")),
          )
          yield* store.move({ pluginId: input.pluginId, checksum })
          return yield* snapshotFor(account)
        }),
      refreshMarketplaces: (input) =>
        Effect.gen(function* () {
          if (distribution.marketplace !== undefined)
            yield* distribution.marketplace.refresh
          return yield* snapshotFor(yield* targetOf(input.personId, undefined))
        }),
      startDownloads: (input) =>
        Effect.gen(function* () {
          const target = yield* targetOf(input.actor.personId, input.space)
          yield* pluginInstallOrder(distribution.plugins, input.pluginIds).pipe(
            Effect.mapError(failure("invalid_command")),
          )
          const requested = [...new Set(input.pluginIds)].map((pluginId) => ({
            pluginId,
            actor: input.actor,
            reason: "Downloaded from the marketplace.",
            occurredAt: input.occurredAt,
            computers: input.computers,
          }))
          for (const command of requested) {
            yield* entryOf(command.pluginId)
            yield* memberMay(command, target, true)
          }
          const current = yield* Ref.get(downloads)
          const commands: ProductPluginLifecycleCommand[] = []
          for (const command of requested) {
            const pluginId = command.pluginId
            if (current.get(pluginId)?.state === "downloading") {
              const landing = downloadLandings.get(pluginId)
              if (target.space !== null && landing !== undefined)
                yield* FiberSet.run(
                  workers,
                  useAfterLanding(command, target, landing),
                )
              continue
            }
            commands.push(command)
            yield* startLanding(pluginId)
            yield* setDownload({
              personId: input.actor.personId,
              target,
              pluginId,
              download: {
                state: "downloading",
                phase: "queued",
                prepared: false,
                attempts: 1,
                retryOffered: false,
                message: null,
              },
            })
          }
          if (commands.length > 0)
            yield* FiberSet.run(workers, download(commands, target))
          return yield* snapshotFor(target)
        }).pipe(Semaphore.withPermit(downloadStarts)),
    })
    yield* offerApps((personId, space) =>
      Effect.gen(function* () {
        const snapshot = yield* lifecycle
          .snapshot({
            personId,
            ...(space === undefined ? {} : { space }),
          })
          .pipe(Effect.mapError((cause) => new Error(cause.message, { cause })))
        const copies = yield* loadedPluginCopies.pipe(Effect.provide(services))
        const kinds = new Map(
          copies.map((copy) => [
            copy.pluginId,
            (copy.artifact.contributions.contributes.accounts?.kinds ?? []).map(
              (kind) => ({ id: kind.id, label: kind.label }),
            ),
          ]),
        )
        return snapshot.plugins.map((plugin) => ({
          ...plugin,
          accountKinds: kinds.get(plugin.pluginId) ?? [],
          setUpBy: pluginSetUpBy(
            copies.filter((copy) => copy.pluginId === plugin.pluginId),
          ),
        }))
      }),
    ).pipe(Effect.provide(services))
    return lifecycle
  }),
)
