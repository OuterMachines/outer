import type { ResourceObserverPublisher } from "@outer/constellation"
import { signInChangesOf } from "#internal/device-code-watch"
import { PluginFoldersSnapshotSchema } from "@outer/gate/contracts/plugin-folders"
import type { ProductPluginDownload } from "@outer/gate/contracts/product-plugin-lifecycle"
import {
  type SetupPermissionsList,
  SetupPermissionsListSchema,
} from "@outer/gate/contracts/processor-setup"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import {
  PLUGIN_SPACE_USAGE_SCHEMA_VERSION,
  PluginSpaceUsageResultSchema,
} from "@outer/gate/contracts/plugin-space-usage"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginEditCopyResultSchema,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
  type ProductPluginUpdate,
  type ProductPluginUpdatesInput,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import {
  UserPluginAccountsChangeInputSchema,
  UserPluginAccountsChangeResultSchema,
  UserPluginAccountsSchema,
  UserPluginAccountSignInSchema,
  UserPluginPairResultSchema,
  type UserPluginSetupStartInput,
  UserPluginSettingsResultSchema,
  UserPluginSetupStartResultSchema,
  UserPluginsResultSchema,
} from "@outer/gate/contracts/user-plugins"
import {
  RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX,
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  RUNTIME_EVENT_SPACE_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  DateTime,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import type {
  ClientGatewayFetch,
  ClientGatewayRequest,
} from "#internal/gateway-request"
import {
  personRecordsChangedWhere,
  watchLiveChanges,
  type SocketReadsSource,
} from "#internal/records-changed"
import {
  grantsWithAccounts,
  PluginsCatalogSchema,
  type PluginListing,
  type PluginSettingField,
  PluginSettingItemFieldSchema,
  PluginSettingItemSchema,
  PluginSettingValueSchema,
  type PluginsCatalog,
  type PluginsCatalogEncoded,
} from "#internal/plugins-contract"
import {
  OuterClientPlugins,
  OuterClientPluginsUnavailable,
  pluginsUnavailable,
} from "#internal/plugins"

export {
  PluginsCatalogSchema,
  type PluginsCatalog,
  type PluginListing,
} from "#internal/plugins-contract"
import * as Crypto from "@outer/utils/crypto"
export { pluginsUnavailable } from "#internal/plugins"

export const PluginsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({
    kind: Schema.Literal("install"),
    pluginId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("uninstall"),
    pluginId: Schema.NonEmptyString,
    purge: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("rollback"),
    pluginId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("edit_copy"),
    pluginId: Schema.NonEmptyString,
    space: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("setup"),
    pluginId: Schema.NonEmptyString,
    space: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("space_enabled"),
    pluginId: Schema.NonEmptyString,
    space: Schema.NonEmptyString,
    enabled: Schema.Boolean,
    accounts: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  }),
  Schema.Struct({
    kind: Schema.Literal("settings"),
    pluginId: Schema.NonEmptyString,
    values: Schema.Record(Schema.String, PluginSettingValueSchema),
    space: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("link"),
    pluginId: Schema.NonEmptyString,
    code: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("grant_permissions"),
    pluginId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("accounts"),
    pluginId: Schema.NonEmptyString,
    change: UserPluginAccountsChangeInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    pluginId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("update_all") }),
  Schema.Struct({ kind: Schema.Literal("refresh_marketplaces") }),
  Schema.Struct({
    kind: Schema.Literal("add_marketplace"),
    address: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_marketplace"),
    id: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("add_folder"),
    path: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_folder"),
    id: Schema.NonEmptyString,
  }),
])
export type PluginsCommand = typeof PluginsCommandSchema.Type
export const PluginsResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    catalog: PluginsCatalogSchema,
    open: Schema.optional(Schema.NonEmptyString),
    signIn: Schema.optional(UserPluginAccountSignInSchema),
    accounts: Schema.optional(UserPluginAccountsSchema),
    accountId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientPluginsUnavailable,
  }),
])
export type PluginsResult = typeof PluginsResultSchema.Type

export interface PluginsLiveSource extends SocketReadsSource {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly subscribeResumed: (listener: () => void) => () => void
}

const PLUGIN_SETUP_EVENTS: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  RUNTIME_EVENT_SPACE_CHANGED,
  "runtime.configuration.updated",
  "runtime.plugin_runtime.started",
  "runtime.plugin_runtime.stopped",
])

const PLUGIN_CATALOG_EVENTS: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  "runtime.configuration.updated",
  "runtime.plugin_runtime.started",
  "runtime.plugin_runtime.stopped",
])

const SpacePlacesChangedSchema = Schema.Struct({
  places: Schema.Literal(true),
})

const catalogPluginIds = (catalog: PluginsCatalogEncoded) =>
  new Set(
    catalog.sections.flatMap((section) =>
      section.plugins.flatMap((plugin) => [
        plugin.id,
        ...(plugin.pluginId === undefined ? [] : [plugin.pluginId]),
      ]),
    ),
  )

const catalogMayHaveChanged = (
  event: { readonly type: string; readonly properties?: unknown },
  pluginIds: ReadonlySet<string>,
) =>
  PLUGIN_CATALOG_EVENTS.has(event.type) ||
  (event.type === RUNTIME_EVENT_SPACE_CHANGED &&
    Schema.is(SpacePlacesChangedSchema)(event.properties)) ||
  personRecordsChangedWhere(
    event,
    (subject) =>
      pluginIds.has(subject) ||
      subject.startsWith(RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX),
  )

const CATALOG_CHANGES_SPACING = Duration.millis(300)

const needsSetup = (catalog: PluginsCatalog, pluginId: string) =>
  catalog.sections.some((section) =>
    section.plugins.some(
      (plugin) =>
        (plugin.id === pluginId || plugin.pluginId === pluginId) &&
        plugin.setup?.state === "needed",
    ),
  )

export const makePluginsLayer = (
  invoke: (command: PluginsCommand) => Promise<PluginsResult>,
  openSetup: (url: string) => void,
  live?: PluginsLiveSource,
) =>
  Layer.effect(
    OuterClientPlugins,
    Effect.gen(function* () {
      const setupChanges = new Set<Queue.Queue<void>>()
      let listedPluginIds: ReadonlySet<string> = new Set()
      const resumed = () => {
        for (const watcher of setupChanges)
          Queue.offerUnsafe(watcher, undefined)
      }
      if (live !== undefined) {
        const releaseEvents = live.subscribe((event) => {
          if (PLUGIN_SETUP_EVENTS.has(event.type))
            for (const watcher of setupChanges)
              Queue.offerUnsafe(watcher, undefined)
        })
        const releaseResumed = live.subscribeResumed(resumed)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releaseEvents()
            releaseResumed()
          }),
        )
      }
      const semaphore = yield* Semaphore.make(1)
      const watches = yield* FiberSet.make<void>()
      const subscribers = new Set<
        ResourceObserverPublisher<PluginsCatalogEncoded>
      >()
      const request = (command: PluginsCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("3 minutes"),
          Effect.flatMap(Schema.decodeUnknownEffect(PluginsResultSchema)),
          Effect.mapError(() => pluginsUnavailable("plugins-unavailable")),
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result)
              : Effect.fail(result.failure),
          ),
        )
      const publishLive = (catalog: PluginsCatalogEncoded) =>
        Effect.sync(() => {
          listedPluginIds = catalogPluginIds(catalog)
        }).pipe(
          Effect.andThen(
            Effect.forEach(
              subscribers,
              (subscriber) => subscriber.live(catalog),
              { discard: true },
            ),
          ),
        )
      const followCatalog = (catalogChanged: Effect.Effect<void>) =>
        catalogChanged.pipe(
          Effect.andThen(
            semaphore.withPermit(
              request({ kind: "list" }).pipe(
                Effect.flatMap((result) => publishLive(result.catalog)),
                Effect.ignore,
              ),
            ),
          ),
          Effect.forever,
        )
      const watchSetup = (pluginId: string) =>
        Effect.acquireRelease(
          Queue.dropping<void>(1).pipe(
            Effect.tap((watcher) =>
              Effect.sync(() => setupChanges.add(watcher)),
            ),
          ),
          (watcher) => Effect.sync(() => setupChanges.delete(watcher)),
        ).pipe(
          Effect.flatMap((watcher) =>
            Queue.take(watcher).pipe(
              Effect.andThen(
                semaphore.withPermit(
                  request({ kind: "list" }).pipe(
                    Effect.tap((result) => publishLive(result.catalog)),
                  ),
                ),
              ),
              Effect.repeat({
                while: (result) => needsSetup(result.catalog, pluginId),
              }),
            ),
          ),
          Effect.scoped,
          Effect.ignore,
        )
      const changed = (command: PluginsCommand) =>
        semaphore
          .withPermit(
            Effect.gen(function* () {
              const result = yield* request(command)
              yield* publishLive(result.catalog)
              return result
            }),
          )
          .pipe(
            Effect.tap((result) =>
              result.open === undefined || !("pluginId" in command)
                ? Effect.void
                : Effect.sync(() => openSetup(result.open!)).pipe(
                    Effect.andThen(
                      FiberSet.run(watches, watchSetup(command.pluginId)),
                    ),
                  ),
            ),
            Effect.forkDetach({ startImmediately: true }),
            Effect.flatMap(Fiber.join),
          )
      const change = (command: PluginsCommand) =>
        changed(command).pipe(Effect.asVoid)
      const waitedSignIn = (
        command: Extract<PluginsCommand, { readonly kind: "accounts" }>,
      ) =>
        request(command).pipe(
          Effect.tap((result) =>
            result.signIn?.step.state === "authorize"
              ? Effect.void
              : semaphore.withPermit(publishLive(result.catalog)),
          ),
        )
      return {
        signInChanges: signInChangesOf(live),
        observe: ({ publish }) =>
          Effect.gen(function* () {
            const catalogChanged =
              live === undefined
                ? Effect.never
                : yield* watchLiveChanges(
                    live,
                    (event) => catalogMayHaveChanged(event, listedPluginIds),
                    { window: CATALOG_CHANGES_SPACING, readsAtOnce: true },
                  )
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const { catalog } = yield* request({ kind: "list" })
                listedPluginIds = catalogPluginIds(catalog)
                yield* publish.initial(catalog)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            return yield* followCatalog(catalogChanged)
          }),
        install: ({ pluginId }) => change({ kind: "install", pluginId }),
        uninstall: ({ pluginId, purge }) =>
          change({
            kind: "uninstall",
            pluginId,
            ...(purge === undefined ? {} : { purge }),
          }),
        rollback: ({ pluginId }) => change({ kind: "rollback", pluginId }),
        editCopy: ({ pluginId, space }) =>
          change({ kind: "edit_copy", pluginId, space }),
        setEnabledInSpace: ({ pluginId, space, enabled, accounts }) =>
          change({
            kind: "space_enabled",
            pluginId,
            space,
            enabled,
            ...(accounts === undefined ? {} : { accounts }),
          }),
        setup: ({ pluginId, space }) =>
          change({
            kind: "setup",
            pluginId,
            ...(space === undefined ? {} : { space }),
          }),
        settings: ({ pluginId, values, space }) =>
          change({
            kind: "settings",
            pluginId,
            values,
            ...(space === undefined ? {} : { space }),
          }),
        link: ({ pluginId, code }) => change({ kind: "link", pluginId, code }),
        grantPermissions: ({ pluginId }) =>
          change({ kind: "grant_permissions", pluginId }),
        accounts: ({ pluginId, change: accountsChange }) =>
          (accountsChange.action === "sign_in_continue" &&
          accountsChange.value === undefined
            ? waitedSignIn({
                kind: "accounts",
                pluginId,
                change: accountsChange,
              })
            : changed({ kind: "accounts", pluginId, change: accountsChange })
          ).pipe(
            Effect.map((result) => ({
              signIn: result.signIn ?? null,
              accounts: result.accounts ?? null,
              accountId: result.accountId ?? null,
            })),
          ),
        folder: (command) => change(command),
        update: ({ pluginId }) =>
          change(
            pluginId === undefined
              ? { kind: "update_all" }
              : { kind: "update", pluginId },
          ),
        refreshMarketplaces: () => change({ kind: "refresh_marketplaces" }),
        marketplace: (command) => change(command),
      }
    }),
  )

const SettingValueSchema = PluginSettingValueSchema
const ItemFieldsSchema = Schema.Struct({ fields: Schema.Array(Schema.Unknown) })
const FormFieldSchema = Schema.Struct({
  type: Schema.Literals([
    "text",
    "textarea",
    "number",
    "switch",
    "select",
    "string_array",
    "places",
    "array",
  ]),
  key: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  scope: Schema.optional(Schema.Literals(["space", "account"])),
  hidden: Schema.optional(Schema.Boolean),
  sensitive: Schema.optional(Schema.Boolean),
  description: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  options: Schema.optional(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
  defaultValue: Schema.optional(SettingValueSchema),
  itemLabel: Schema.optional(Schema.NonEmptyString),
  itemNameKey: Schema.optional(Schema.String),
  of: Schema.optional(ItemFieldsSchema),
  defaultItem: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
const FormSchema = Schema.Struct({ fields: Schema.Array(Schema.Unknown) })
const SecretRefValueSchema = Schema.Struct({ secret: Schema.String })

export const settingFieldsOf = (
  plugin: Pick<
    (typeof UserPluginsResultSchema.Type)["plugins"][number],
    "settingsForm" | "settings"
  >,
): ReadonlyArray<PluginSettingField> =>
  Option.match(Schema.decodeUnknownOption(FormSchema)(plugin.settingsForm), {
    onNone: () => [],
    onSome: (form) =>
      form.fields.flatMap((raw) =>
        Option.match(Schema.decodeUnknownOption(FormFieldSchema)(raw), {
          onNone: () => [],
          onSome: (field) => {
            if (field.hidden === true) return []
            const stored = plugin.settings?.[field.key]
            const sensitive = field.sensitive === true
            const value = sensitive
              ? Option.none()
              : Schema.decodeUnknownOption(SettingValueSchema)(stored)
            const entry: Types.Mutable<PluginSettingField> = {
              key: field.key,
              label: field.label,
              type: field.type,
              sensitive,
              saved: sensitive && Schema.is(SecretRefValueSchema)(stored),
            }
            if (field.scope !== undefined) entry.scope = field.scope
            if (field.description !== undefined)
              entry.description = field.description
            if (field.placeholder !== undefined)
              entry.placeholder = field.placeholder
            if (field.options !== undefined) entry.options = field.options
            if (field.type === "array") {
              const fields = (field.of?.fields ?? []).flatMap((nested) =>
                Option.toArray(
                  Schema.decodeUnknownOption(PluginSettingItemFieldSchema)(
                    nested,
                  ),
                ),
              )
              if (fields.length !== (field.of?.fields ?? []).length) return []
              entry.item = {
                label: field.itemLabel ?? field.label,
                fields,
                blank: Option.getOrElse(
                  Schema.decodeUnknownOption(PluginSettingItemSchema)(
                    field.defaultItem,
                  ),
                  () => ({}),
                ),
                ...(field.itemNameKey === undefined
                  ? {}
                  : { nameKey: field.itemNameKey }),
              }
            }
            if (Option.isSome(value)) entry.value = value.value
            else if (stored === undefined && field.defaultValue !== undefined)
              entry.value = field.defaultValue
            return [entry]
          },
        }),
      ),
  })

const versionOf = (version: string | null) => {
  const listed: Pick<Types.Mutable<PluginListing>, "version"> = {}
  if (version !== null && version.length > 0) listed.version = version
  return listed
}

const updateOf = (update: ProductPluginUpdate | undefined) => {
  const listed: Pick<Types.Mutable<PluginListing>, "update"> = {}
  if (update !== undefined)
    listed.update =
      update.version === null || update.version.length === 0
        ? {}
        : { version: update.version }
  return listed
}

const imageOf = (image: string | undefined) => {
  const listed: Pick<Types.Mutable<PluginListing>, "image"> = {}
  if (image !== undefined && image.length > 0) listed.image = image
  return listed
}

const PERMISSIONS_WAIT = "1 second"
const productPluginsPath = "/gateway/v1/internal/users/me/product-plugins"
const userPluginsPath = "/gateway/v1/internal/users/me/plugins"
const spacePluginUsagePath = "/gateway/v1/internal/spaces/plugins"
const spacesPath = "/gateway/v1/internal/spaces"
const setupPermissionsPath =
  "/gateway/v1/internal/users/me/processor-setup/permissions"
const SpaceChoicesSchema = Schema.Struct({
  spaces: Schema.Array(
    Schema.Struct({
      slug: Schema.NonEmptyString,
      displayName: Schema.String,
      id: Schema.optional(Schema.NonEmptyString),
      spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})
const productKey = (id: string) => `product:${encodeURIComponent(id)}`
const localKey = (folder: string, entry: string) =>
  `local:${encodeURIComponent(folder)}:${encodeURIComponent(entry)}`
const installedKey = (id: string) => `installed:${encodeURIComponent(id)}`
const marketplaceKey = (id: string) => `marketplace:${encodeURIComponent(id)}`
const monogram = (name: string) => name.trim().slice(0, 2).toUpperCase() || "P"

const RefusalBodySchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})
const decodeRefusalBody = Schema.decodeUnknownOption(RefusalBodySchema)
const PluginServiceRefusalSchema = Schema.Struct({
  data: Schema.Struct({
    code: Schema.Literals(["download_failed", "persistence_failed"]),
    message: Schema.String,
  }),
})
const decodePluginServiceRefusal = Schema.decodeUnknownOption(
  PluginServiceRefusalSchema,
)

const refusedChange = (response: {
  readonly status: number
  readonly body: unknown
}) => {
  const refusal =
    response.status === 400 || response.status === 403
      ? decodeRefusalBody(response.body)
      : response.status === 503
        ? decodePluginServiceRefusal(response.body)
        : Option.none()
  return Option.isSome(refusal)
    ? {
        ...pluginsUnavailable("plugins-unavailable"),
        refusal: refusal.value.data.message.replace(/^[a-z_]+: /u, ""),
      }
    : pluginsUnavailable("plugins-unavailable")
}

export const makePluginsGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const call = <A>(
    path: string,
    schema: Schema.Decoder<A>,
    method: ClientGatewayRequest["method"] = "GET",
    body?: unknown,
  ) =>
    Effect.tryPromise((signal) =>
      input.request({
        method,
        path,
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    ).pipe(
      Effect.timeout("3 minutes"),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(refusedChange(response)),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        ),
      ),
      Effect.map((envelope) => envelope.data),
    )
  let knownPermissions: SetupPermissionsList | undefined
  const freshPermissions = call(
    setupPermissionsPath,
    SetupPermissionsListSchema,
  ).pipe(
    Effect.tap((list) =>
      Effect.sync(() => {
        knownPermissions = list
      }),
    ),
    Effect.orElseSucceed(
      (): SetupPermissionsList => knownPermissions ?? { permissions: [] },
    ),
  )
  const readPermissions = Effect.suspend(() => {
    const known = knownPermissions
    if (known === undefined) return freshPermissions
    return freshPermissions.pipe(
      Effect.forkDetach({ startImmediately: true }),
      Effect.flatMap((refresh) =>
        Fiber.join(refresh).pipe(
          Effect.timeoutOption(PERMISSIONS_WAIT),
          Effect.map(Option.getOrElse(() => known)),
        ),
      ),
    )
  })
  const read = () =>
    Effect.all(
      {
        product: call(productPluginsPath, ProductPluginLifecycleSnapshotSchema),
        folders: call(
          `${productPluginsPath}/folders`,
          PluginFoldersSnapshotSchema,
        ),
        user: call(userPluginsPath, UserPluginsResultSchema),
        usage: call(spacePluginUsagePath, PluginSpaceUsageResultSchema).pipe(
          Effect.orElseSucceed(() => ({
            schemaVersion: PLUGIN_SPACE_USAGE_SCHEMA_VERSION,
            plugins: [],
          })),
        ),
        spaces: call(spacesPath, SpaceChoicesSchema).pipe(
          Effect.orElseSucceed(() => ({ spaces: [] })),
        ),
        permissions: readPermissions,
      },
      { concurrency: "unbounded" },
    )
  const megabytes = (bytes: number) => `${Math.round(bytes / 1_048_576)} MB`
  const installPhasePercent = {
    queued: 0,
    preparing: 15,
    verifying: 35,
    copying: 55,
    prepared: 75,
    configuring: 90,
  } as const
  const installPhaseDetail = {
    queued: "Waiting",
    preparing: "Preparing integration",
    verifying: "Checking files",
    copying: "Copying files",
    prepared: "Prepared",
    configuring: "Finishing setup",
  } as const
  const downloadOf = (
    download: ProductPluginDownload | null,
  ): Pick<Types.Mutable<PluginListing>, "download"> => {
    if (download === null) return {}
    if (download.state === "failed")
      return {
        download: {
          state: "failed",
          percent: 0,
          detail: "",
          failure: download.message ?? "Installation failed. Try again.",
        },
      }
    const pack = download.runtimePack
    if (pack !== undefined)
      return {
        download: {
          state: "downloading",
          percent:
            pack.phase === "downloading" && pack.expectedBytes !== null
              ? (pack.receivedBytes / Math.max(pack.expectedBytes, 1)) * 100
              : pack.phase === "resolving"
                ? 0
                : 100,
          detail:
            pack.phase === "resolving"
              ? "Starting the download"
              : pack.phase !== "downloading"
                ? "Installing"
                : pack.expectedBytes === null
                  ? `${megabytes(pack.receivedBytes)} downloaded`
                  : `${megabytes(pack.receivedBytes)} of ${megabytes(pack.expectedBytes)}`,
          failure: null,
        },
      }
    const phase = download.phase ?? "queued"
    return {
      download: {
        state: "downloading",
        percent: installPhasePercent[phase],
        detail: download.message ?? installPhaseDetail[phase],
        failure: null,
      },
    }
  }
  const catalog = (
    snapshot: Effect.Success<ReturnType<typeof read>>,
  ): PluginsCatalog => {
    const installed: string[] = []
    const enabledIn = new Map(
      snapshot.usage.plugins.map(
        (plugin) =>
          [
            plugin.pluginId,
            plugin.enabledIn.map((space) => space.spaceSlug),
          ] as const,
      ),
    )
    const spacesOf = (pluginId: string | null | undefined) => {
      const listed: Pick<Types.Mutable<PluginListing>, "enabledIn"> = {}
      const slugs =
        pluginId === null || pluginId === undefined
          ? undefined
          : enabledIn.get(pluginId)
      if (slugs !== undefined && slugs.length > 0) listed.enabledIn = slugs
      return listed
    }
    const users = new Map(
      snapshot.user.plugins.map((plugin) => [plugin.pluginId, plugin] as const),
    )
    const installedOf = (pluginId: string | null | undefined) => {
      const user =
        pluginId === null || pluginId === undefined
          ? undefined
          : users.get(pluginId)
      const extra: Pick<
        Types.Mutable<PluginListing>,
        "setup" | "settings" | "linkAction" | "permissions" | "accounts"
      > = {}
      if (user === undefined) return extra
      const permissions = snapshot.permissions.permissions.find(
        (entry) => entry.pluginId === user.pluginId,
      )
      if (permissions !== undefined)
        extra.permissions = {
          application: permissions.application.displayName,
          grantable: permissions.grantable === true,
          items: permissions.permissions,
        }
      const settings = settingFieldsOf(user)
      if (user.setup !== null) {
        const { account, ...setup } = user.setup
        extra.setup = account === null ? setup : { ...setup, account }
      }
      if (user.linkAction !== null) extra.linkAction = user.linkAction
      if (user.accounts !== null) extra.accounts = user.accounts
      if (settings.length > 0) extra.settings = settings
      return extra
    }
    const personal = new Map(
      (snapshot.product.marketplaces ?? [])
        .filter((marketplace) => marketplace.personal)
        .map((marketplace) => [marketplace.id, marketplace] as const),
    )
    const marketplaceOf = (marketplace: string | undefined) => {
      const listed: Pick<Types.Mutable<PluginListing>, "marketplace"> = {}
      if (marketplace !== undefined && personal.has(marketplace))
        listed.marketplace = marketplace
      return listed
    }
    const product: PluginListing[] = snapshot.product.plugins.map((plugin) => {
      const id = productKey(plugin.pluginId)
      if (plugin.installed) installed.push(id)
      const name = plugin.displayName || plugin.pluginId
      return {
        id,
        pluginId: plugin.pluginId,
        name,
        description: plugin.description ?? "",
        role: plugin.role,
        default: plugin.default,
        monogram: monogram(name),
        ...imageOf(plugin.image),
        categories: [
          plugin.marketplace !== undefined && personal.has(plugin.marketplace)
            ? marketplaceKey(plugin.marketplace)
            : "product",
        ],
        ...marketplaceOf(plugin.marketplace),
        ...versionOf(plugin.about.version),
        about: {
          adds: plugin.about.adds,
          setup: plugin.about.setup,
          settings: plugin.about.settings,
          asksPasswords: plugin.asksPasswords,
          ...(plugin.usesAccounts === undefined ||
          plugin.usesAccounts.length === 0
            ? {}
            : { usesAccounts: plugin.usesAccounts }),
        },
        managedReason: plugin.managedReason,
        ...(plugin.installed ? installedOf(plugin.pluginId) : undefined),
        ...spacesOf(plugin.pluginId),
        ...updateOf(plugin.update),
        ...(plugin.rollback === undefined ? {} : { rollback: {} }),
        ...downloadOf(plugin.download),
      }
    })
    const productIds = new Set(
      snapshot.product.plugins.map((plugin) => plugin.pluginId),
    )
    const localSections = snapshot.folders.folders.map((folder) => ({
      id: `folder:${folder.id}`,
      label: folder.path,
      plugins: folder.plugins.map((plugin): PluginListing => {
        const id = localKey(folder.id, plugin.entry)
        if (plugin.installed) installed.push(id)
        if (plugin.pluginId && plugin.installed) productIds.add(plugin.pluginId)
        const user =
          plugin.installed && plugin.pluginId !== null
            ? users.get(plugin.pluginId)
            : undefined
        const name = user?.displayName || plugin.name
        const listing: Types.Mutable<PluginListing> = {
          id,
          name,
          description: user?.description ?? plugin.description,
          monogram: monogram(name),
          categories: ["local"],
          local: true,
          ...versionOf(plugin.version),
          ...(plugin.installed ? installedOf(plugin.pluginId) : {}),
          ...spacesOf(plugin.pluginId),
        }
        if (plugin.pluginId) listing.pluginId = plugin.pluginId
        return listing
      }),
    }))
    const user: PluginListing[] = snapshot.user.plugins
      .filter((plugin) => !productIds.has(plugin.pluginId))
      .map((plugin) => {
        const id = installedKey(plugin.pluginId)
        installed.push(id)
        const name = plugin.displayName || plugin.pluginId
        return {
          id,
          pluginId: plugin.pluginId,
          name,
          description: plugin.description ?? "",
          monogram: monogram(name),
          categories: ["installed"],
          ...installedOf(plugin.pluginId),
          ...spacesOf(plugin.pluginId),
        }
      })
    const enabledInSpaces = new Set(
      snapshot.usage.plugins
        .filter((plugin) => plugin.enabledIn.length > 0)
        .map((plugin) => plugin.pluginId),
    )
    const inSpaces = snapshot.product.plugins
      .filter(
        (plugin) => !plugin.installed && enabledInSpaces.has(plugin.pluginId),
      )
      .map((plugin) => productKey(plugin.pluginId))
    return {
      version: 1,
      installed,
      inSpaces,
      spaces: snapshot.spaces.spaces
        .filter((space) => !isAccountSpace(space))
        .map((space) => ({
          slug: space.slug,
          name: space.displayName,
          id: space.id,
          avatar: space.spaceAvatar || undefined,
        })),
      folders: snapshot.folders.folders.map(({ id, path, error }) => ({
        id,
        path,
        error,
      })),
      marketplaces: snapshot.product.marketplaces ?? [],
      categories: [
        { id: "all", label: "All" },
        { id: "product", label: snapshot.product.productName },
        ...[...personal.values()].map((marketplace) => ({
          id: marketplaceKey(marketplace.id),
          label: marketplace.label,
        })),
        { id: "installed", label: "Installed" },
        { id: "local", label: "Local folders" },
      ],
      sections: [
        {
          id: "product",
          label: snapshot.product.productName,
          plugins: product.filter((plugin) => plugin.marketplace === undefined),
        },
        ...[...personal.values()].map((marketplace) => ({
          id: marketplaceKey(marketplace.id),
          label: marketplace.label,
          plugins: product.filter(
            (plugin) => plugin.marketplace === marketplace.id,
          ),
        })),
        { id: "installed", label: "Installed plugins", plugins: user },
        ...localSections,
      ].filter((section) => section.plugins.length > 0),
    }
  }
  const pluginIdOf = (
    snapshot: Effect.Success<ReturnType<typeof read>>,
    key: string,
  ) =>
    snapshot.product.plugins.find(
      (plugin) =>
        productKey(plugin.pluginId) === key || plugin.pluginId === key,
    )?.pluginId ??
    snapshot.folders.folders
      .flatMap((folder) =>
        folder.plugins.map((plugin) => ({
          pluginId: plugin.pluginId,
          key: localKey(folder.id, plugin.entry),
        })),
      )
      .find((plugin) => plugin.key === key)?.pluginId ??
    snapshot.user.plugins.find(
      (plugin) =>
        installedKey(plugin.pluginId) === key || plugin.pluginId === key,
    )?.pluginId
  const startSetup = (pluginId: string, space?: string, signIn?: true) => {
    const body: Types.Mutable<UserPluginSetupStartInput> = {}
    if (space !== undefined) body.space = space
    if (signIn !== undefined) body.signIn = signIn
    return call(
      `${userPluginsPath}/${encodeURIComponent(pluginId)}/setup`,
      UserPluginSetupStartResultSchema,
      "POST",
      body,
    )
  }
  const grantsInSpace = (
    pluginId: string,
    space: string,
    accounts: ReadonlyArray<string> | undefined,
  ) =>
    call(
      `${productPluginsPath}?space=${encodeURIComponent(space)}`,
      ProductPluginLifecycleSnapshotSchema,
    ).pipe(
      Effect.map((scoped) =>
        grantsWithAccounts(
          scoped.plugins.find((plugin) => plugin.pluginId === pluginId)
            ?.grants ?? {},
          accounts,
        ),
      ),
    )
  const lifecycleCommand = (reason: string) =>
    Effect.gen(function* () {
      return {
        schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
        commandId: yield* (yield* Crypto.Crypto).randomUUIDv4,
        reason,
        occurredAt: DateTime.formatIso(yield* DateTime.now),
      }
    })
  return (
    value: PluginsCommand,
  ): Effect.Effect<PluginsResult, never, Crypto.Crypto> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(PluginsCommandSchema, {
        onExcessProperty: "error",
      })(value)
      let snapshot = yield* read()
      if (command.kind === "add_folder" || command.kind === "remove_folder") {
        yield* call(
          `${productPluginsPath}/folders`,
          PluginFoldersSnapshotSchema,
          "POST",
          command.kind === "add_folder"
            ? { kind: "add", path: command.path }
            : { kind: "remove", id: command.id },
        )
        snapshot = yield* read()
      }
      if (command.kind === "update" || command.kind === "update_all") {
        const pluginId =
          command.kind === "update"
            ? pluginIdOf(snapshot, command.pluginId)
            : undefined
        if (command.kind === "update" && !pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        const lifecycle = yield* lifecycleCommand("Updated from Plugins")
        const body: Types.Mutable<ProductPluginUpdatesInput> = {
          schemaVersion: lifecycle.schemaVersion,
          occurredAt: lifecycle.occurredAt,
        }
        if (pluginId !== undefined) body.pluginIds = [pluginId]
        yield* call(
          `${productPluginsPath}/updates`,
          ProductPluginLifecycleSnapshotSchema,
          "POST",
          body,
        )
        snapshot = yield* read()
      }
      if (
        command.kind === "add_marketplace" ||
        command.kind === "remove_marketplace"
      ) {
        yield* call(
          `${productPluginsPath}/marketplaces`,
          ProductPluginLifecycleSnapshotSchema,
          "POST",
          command.kind === "add_marketplace"
            ? {
                schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                kind: "add",
                address: command.address,
              }
            : {
                schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                kind: "remove",
                id: command.id,
              },
        )
        snapshot = yield* read()
      }
      if (command.kind === "refresh_marketplaces") {
        yield* call(
          `${productPluginsPath}/marketplaces/refresh`,
          ProductPluginLifecycleSnapshotSchema,
          "POST",
        )
        snapshot = yield* read()
      }
      if (command.kind === "uninstall") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${productPluginsPath}/${encodeURIComponent(pluginId)}/uninstall`,
          ProductPluginLifecycleMutationResultSchema,
          "POST",
          {
            ...(yield* lifecycleCommand("Uninstalled from Plugins")),
            ...(command.purge === undefined ? {} : { purge: command.purge }),
          },
        )
        snapshot = yield* read()
      }
      if (command.kind === "rollback") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${productPluginsPath}/rollback`,
          ProductPluginLifecycleSnapshotSchema,
          "POST",
          {
            schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
            occurredAt: new Date().toISOString(),
            pluginId,
          },
        )
        snapshot = yield* read()
      }
      if (command.kind === "edit_copy") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${productPluginsPath}/${encodeURIComponent(pluginId)}/edit-copy`,
          ProductPluginEditCopyResultSchema,
          "POST",
          {
            schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
            occurredAt: new Date().toISOString(),
            space: command.space,
          },
        )
      }
      if (command.kind === "install") {
        const local = snapshot.folders.folders
          .flatMap((folder) =>
            folder.plugins.map((plugin) => ({
              folderId: folder.id,
              entry: plugin.entry,
              key: localKey(folder.id, plugin.entry),
            })),
          )
          .find((plugin) => plugin.key === command.pluginId)
        const plugin = snapshot.product.plugins.find(
          (item) => productKey(item.pluginId) === command.pluginId,
        )
        if (local) {
          yield* call(
            `${productPluginsPath}/folders`,
            PluginFoldersSnapshotSchema,
            "POST",
            { kind: "install", id: local.folderId, entry: local.entry },
          )
        } else if (plugin) {
          if (!plugin.installed)
            yield* call(
              `${productPluginsPath}/${encodeURIComponent(plugin.pluginId)}/install`,
              ProductPluginLifecycleMutationResultSchema,
              "POST",
              yield* lifecycleCommand("Installed from Settings Plugins"),
            )
        } else return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        snapshot = yield* read()
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        const needed = snapshot.user.plugins.find(
          (entry) =>
            entry.pluginId === pluginId &&
            entry.setup?.state === "needed" &&
            entry.setup.auto,
        )
        if (needed !== undefined) {
          const started = yield* startSetup(needed.pluginId)
          snapshot = yield* read()
          return {
            kind: "success" as const,
            catalog: catalog(snapshot),
            ...(started.open === null ? {} : { open: started.open }),
          }
        }
      }
      if (command.kind === "space_enabled") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        const grants = command.enabled
          ? yield* grantsInSpace(pluginId, command.space, command.accounts)
          : {}
        yield* call(
          `${productPluginsPath}/${encodeURIComponent(pluginId)}/${command.enabled ? "enable" : "disable"}`,
          ProductPluginLifecycleMutationResultSchema,
          "POST",
          {
            ...(yield* lifecycleCommand(
              command.enabled
                ? "Turned on in a Space"
                : "Turned off in a Space",
            )),
            space: command.space,
            ...(Object.keys(grants).length === 0 ? {} : { grants }),
          },
        )
        snapshot = yield* read()
      }
      if (command.kind === "settings") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${userPluginsPath}/${encodeURIComponent(pluginId)}/settings`,
          UserPluginSettingsResultSchema,
          "PUT",
          {
            settings: command.values,
            ...(command.space === undefined ? {} : { space: command.space }),
          },
        )
        snapshot = yield* read()
        const signIn =
          command.space === undefined
            ? undefined
            : yield* startSetup(pluginId, command.space, true).pipe(
                Effect.map((started) => started.open ?? undefined),
                Effect.orElseSucceed(() => undefined),
              )
        if (signIn !== undefined)
          return {
            kind: "success" as const,
            catalog: catalog(snapshot),
            open: signIn,
          }
      }
      if (command.kind === "link") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        const linkAction = snapshot.user.plugins.find(
          (plugin) => plugin.pluginId === pluginId,
        )?.linkAction
        if (!pluginId || linkAction === undefined || linkAction === null)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${userPluginsPath}/${encodeURIComponent(pluginId)}/pair`,
          UserPluginPairResultSchema,
          "POST",
          { actionId: linkAction, input: { pairCode: command.code } },
        )
        snapshot = yield* read()
      }
      if (command.kind === "grant_permissions") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        const entry = snapshot.permissions.permissions.find(
          (permissions) => permissions.pluginId === pluginId,
        )
        if (!pluginId || entry === undefined)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        yield* call(
          `${setupPermissionsPath}/grant`,
          SetupPermissionsListSchema,
          "POST",
          { pluginId, serverId: entry.serverId },
        )
        snapshot = yield* read()
      }
      if (command.kind === "accounts") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        const changedAccounts = yield* call(
          `${userPluginsPath}/${encodeURIComponent(pluginId)}/accounts`,
          UserPluginAccountsChangeResultSchema,
          "POST",
          command.change,
        )
        snapshot = yield* read()
        return {
          kind: "success" as const,
          catalog: catalog(snapshot),
          accounts: changedAccounts.accounts,
          accountId: changedAccounts.accountId,
          ...(changedAccounts.signIn === null
            ? {}
            : { signIn: changedAccounts.signIn }),
        }
      }
      if (command.kind === "setup") {
        const pluginId = pluginIdOf(snapshot, command.pluginId)
        if (!pluginId)
          return yield* Effect.fail(pluginsUnavailable("plugin-not-found"))
        const started = yield* startSetup(pluginId, command.space)
        snapshot = yield* read()
        return {
          kind: "success" as const,
          catalog: catalog(snapshot),
          ...(started.open === null ? {} : { open: started.open }),
        }
      }
      return { kind: "success" as const, catalog: catalog(snapshot) }
    }).pipe(
      Effect.catch((failure) =>
        Effect.succeed({
          kind: "failed" as const,
          failure: Schema.is(OuterClientPluginsUnavailable)(failure)
            ? failure
            : pluginsUnavailable("plugins-unavailable"),
        }),
      ),
    )
}
