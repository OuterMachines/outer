import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  type UserPluginAccountsChangeInput,
  UserPluginAccountsChangeInputSchema,
  type UserPluginAccounts,
  type UserPluginAccountsChangeResult,
  UserPluginAccountSignInSchema,
} from "@outer/gate/contracts/user-plugins"
import { Context, Effect, Schema, type Scope } from "effect"
import {
  publishIdleSignInWatch,
  type SignInChanges,
  watchDeviceCodeSignIn,
} from "#internal/device-code-watch"

import {
  PluginsCatalogSchema,
  type PluginsCatalogEncoded,
  type PluginSettingValue,
  PluginSettingValueSchema,
} from "#internal/plugins-contract"

export const OuterClientPluginsUnavailable = Schema.TaggedStruct(
  "OuterClientPluginsUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["plugins-unavailable", "plugin-not-found"]),
    redacted: Schema.Literal(true),
    refusal: Schema.optional(Schema.String),
  },
)
export type OuterClientPluginsUnavailable =
  typeof OuterClientPluginsUnavailable.Type

export const pluginsUnavailable = (
  reason: OuterClientPluginsUnavailable["reason"],
): OuterClientPluginsUnavailable => ({
  _tag: "OuterClientPluginsUnavailable",
  version: 1,
  reason,
  redacted: true,
})

export interface OuterClientPluginsService {
  readonly signInChanges?: SignInChanges
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<PluginsCatalogEncoded>
  }) => Effect.Effect<void, OuterClientPluginsUnavailable, Scope.Scope>
  readonly install: (input: {
    readonly pluginId: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly uninstall: (input: {
    readonly pluginId: string
    readonly purge?: boolean
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly rollback: (input: {
    readonly pluginId: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly editCopy: (input: {
    readonly pluginId: string
    readonly space: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly setEnabledInSpace: (input: {
    readonly pluginId: string
    readonly space: string
    readonly enabled: boolean
    readonly accounts?: ReadonlyArray<string>
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly setup: (input: {
    readonly pluginId: string
    readonly space?: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly settings: (input: {
    readonly pluginId: string
    readonly values: Readonly<Record<string, PluginSettingValue>>
    readonly space?: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly link: (input: {
    readonly pluginId: string
    readonly code: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly grantPermissions: (input: {
    readonly pluginId: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly accounts: (input: {
    readonly pluginId: string
    readonly change: UserPluginAccountsChangeInput
  }) => Effect.Effect<
    {
      readonly signIn: UserPluginAccountsChangeResult["signIn"]
      readonly accounts: UserPluginAccounts | null
      readonly accountId: string | null
    },
    OuterClientPluginsUnavailable
  >
  readonly folder: (
    input:
      | { readonly kind: "add_folder"; readonly path: string }
      | { readonly kind: "remove_folder"; readonly id: string }
      | { readonly kind: "list" },
  ) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly update: (input: {
    readonly pluginId?: string
  }) => Effect.Effect<void, OuterClientPluginsUnavailable>
  readonly refreshMarketplaces: () => Effect.Effect<
    void,
    OuterClientPluginsUnavailable
  >
  readonly marketplace: (
    input:
      | { readonly kind: "add_marketplace"; readonly address: string }
      | { readonly kind: "remove_marketplace"; readonly id: string },
  ) => Effect.Effect<void, OuterClientPluginsUnavailable>
}

export class OuterClientPlugins extends Context.Service<
  OuterClientPlugins,
  OuterClientPluginsService
>()("@outer/client/internal/OuterClientPlugins") {}

const OuterPluginsResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const PLUGINS_KEY = "plugins" as const

export const OuterPluginsResource = Resource.define({
  id: "outer.plugins.catalog",
  input: OuterPluginsResourceInputSchema,
  value: PluginsCatalogSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins] as const,
  key: { codec: Schema.Literal(PLUGINS_KEY), select: () => PLUGINS_KEY },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterPluginsResourceInputSchema.Type
    readonly key: typeof PLUGINS_KEY
    readonly publish: ResourceObserverPublisher<PluginsCatalogEncoded>
  }): Effect.Effect<
    void,
    OuterClientPluginsUnavailable,
    OuterClientPlugins | Scope.Scope
  > =>
    Effect.gen(function* () {
      const plugins = yield* OuterClientPlugins
      yield* plugins.observe({ publish: input.publish })
    }),
})

const PluginInstallInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  pluginId: Schema.String.check(Schema.isMinLength(1)),
})
const PluginInstallSuccessSchema = Schema.Struct({ version: Schema.Literal(1) })
const PluginInstallFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("plugin-install-failure"),
  reason: Schema.Literals(["plugins-unavailable", "plugin-not-found"]),
  redacted: Schema.Literal(true),
  refusal: Schema.optional(Schema.String),
})

export const PluginInstallAction = Action.define({
  id: "plugins.install",
  input: PluginInstallInputSchema,
  success: PluginInstallSuccessSchema,
  failure: PluginInstallFailureSchema,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The plugin could not be added. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const plugins = yield* OuterClientPlugins
      yield* plugins.install({ pluginId: input.pluginId }).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "plugin-install-failure",
              reason: failure.reason,
              redacted: true,
              ...(failure.refusal === undefined
                ? {}
                : { refusal: failure.refusal }),
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const PluginSetupInputSchema = Schema.Struct({
  ...PluginInstallInputSchema.fields,
  space: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
})

export const PluginSetupAction = Action.define({
  id: "plugins.setup",
  input: PluginSetupInputSchema,
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugin could not be set up." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).setup({
        pluginId: input.pluginId,
        ...(input.space === undefined ? {} : { space: input.space }),
      })
      return { version: 1 as const }
    }),
})

const PluginSettingsInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  pluginId: Schema.String.check(Schema.isMinLength(1)),
  values: Schema.Record(Schema.String, PluginSettingValueSchema),
})

export const PluginSettingsAction = Action.define({
  id: "plugins.settings",
  input: PluginSettingsInputSchema,
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The settings could not be saved." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).settings({
        pluginId: input.pluginId,
        values: input.values,
      })
      return { version: 1 as const }
    }),
})

export const PluginRollbackAction = Action.define({
  id: "plugins.rollback",
  input: PluginInstallInputSchema,
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The earlier build could not be restored." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).rollback({ pluginId: input.pluginId })
      return { version: 1 as const }
    }),
})

export const PluginUninstallAction = Action.define({
  id: "plugins.uninstall",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.NonEmptyString,
    purge: Schema.optional(Schema.Boolean),
  }),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugin could not be removed." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).uninstall({
        pluginId: input.pluginId,
        ...(input.purge === undefined ? {} : { purge: input.purge }),
      })
      return { version: 1 as const }
    }),
})

export const PluginGrantPermissionsAction = Action.define({
  id: "plugins.grant-permissions",
  input: PluginInstallInputSchema,
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "macOS could not be asked for the permissions." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).grantPermissions({
        pluginId: input.pluginId,
      })
      return { version: 1 as const }
    }),
})

const PluginAccountsSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  signIn: Schema.NullOr(UserPluginAccountSignInSchema),
  accountId: Schema.NullOr(Schema.String),
})

export const PluginAccountsAction = Action.define({
  id: "plugins.accounts",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.NonEmptyString,
    change: UserPluginAccountsChangeInputSchema,
  }),
  success: PluginAccountsSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label: failure.refusal ?? "The account could not be changed.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const { signIn, accountId } = yield* (yield* OuterClientPlugins).accounts(
        {
          pluginId: input.pluginId,
          change: input.change,
        },
      )
      return { version: 1 as const, signIn, accountId }
    }),
})

const PluginAccountSignInWatchInputSchema = Schema.Struct({
  pluginId: Schema.NullOr(Schema.NonEmptyString),
  loginId: Schema.NullOr(Schema.NonEmptyString),
  expiresAt: Schema.NullOr(Schema.String),
})
export type PluginAccountSignInWatchInput =
  typeof PluginAccountSignInWatchInputSchema.Type

export const PluginAccountSignInWatchResource = Resource.define({
  id: "outer.plugins.account-sign-in-watch",
  input: PluginAccountSignInWatchInputSchema,
  value: Schema.NullOr(UserPluginAccountSignInSchema),
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins] as const,
  key: {
    codec: Schema.String,
    select: ({ pluginId, loginId }) =>
      pluginId === null || loginId === null
        ? "idle"
        : JSON.stringify([pluginId, loginId]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: PluginAccountSignInWatchInput
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof UserPluginAccountSignInSchema.Encoded | null
    >
  }): Effect.Effect<
    void,
    OuterClientPluginsUnavailable,
    OuterClientPlugins | Scope.Scope
  > =>
    Effect.gen(function* () {
      const plugins = yield* OuterClientPlugins
      const { pluginId, loginId } = input.input
      if (pluginId === null || loginId === null)
        return yield* publishIdleSignInWatch(input.publish, null)
      return yield* watchDeviceCodeSignIn({
        poll: plugins
          .accounts({
            pluginId,
            change: { action: "sign_in_continue", loginId },
          })
          .pipe(Effect.map((result) => result.signIn)),
        waiting: (value) => value?.step.state === "authorize",
        transient: (failure) => failure.refusal === undefined,
        pending: null,
        expiresAt: input.input.expiresAt,
        publish: input.publish,
        changes: plugins.signInChanges,
      })
    }),
})

export const PluginSpaceEnabledAction = Action.define({
  id: "plugins.space-enabled",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.NonEmptyString,
    space: Schema.NonEmptyString,
    enabled: Schema.Boolean,
    accounts: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  }),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The plugin could not be turned on or off there.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).setEnabledInSpace({
        pluginId: input.pluginId,
        space: input.space,
        enabled: input.enabled,
        ...(input.accounts === undefined ? {} : { accounts: input.accounts }),
      })
      return { version: 1 as const }
    }),
})

export const PluginFolderAction = Action.define({
  id: "plugins.folders.change",
  input: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("add_folder"),
      path: Schema.NonEmptyString,
    }),
    Schema.Struct({
      kind: Schema.Literal("remove_folder"),
      id: Schema.NonEmptyString,
    }),
    Schema.Struct({ kind: Schema.Literal("list") }),
  ]),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugin folder could not be updated." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).folder(input)
      return { version: 1 as const }
    }),
})

export const PluginUpdateAction = Action.define({
  id: "plugins.update",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.optional(Schema.NonEmptyString),
  }),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugins could not be updated." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).update(
        input.pluginId === undefined ? {} : { pluginId: input.pluginId },
      )
      return { version: 1 as const }
    }),
})

export const PluginMarketplacesRefreshAction = Action.define({
  id: "plugins.marketplaces.refresh",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugin marketplaces could not be read." }),
  },
  run: () =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).refreshMarketplaces()
      return { version: 1 as const }
    }),
})

export const PluginMarketplaceAction = Action.define({
  id: "plugins.marketplaces.change",
  input: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("add_marketplace"),
      address: Schema.NonEmptyString,
    }),
    Schema.Struct({
      kind: Schema.Literal("remove_marketplace"),
      id: Schema.NonEmptyString,
    }),
  ]),
  success: PluginInstallSuccessSchema,
  failure: OuterClientPluginsUnavailable,
  requires: [OuterClientPlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The plugin marketplace could not be changed." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientPlugins).marketplace(input)
      return { version: 1 as const }
    }),
})
