import type { ResourceObserverPublisher } from "@outer/constellation"
import { signInChangesOf } from "#internal/device-code-watch"
import {
  ProcessorSetupImportResultSchema,
  type ProcessorSetupStatus,
  ProcessorSetupStatusSchema,
} from "@outer/gate/contracts/processor-setup"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginLifecycleSnapshotSchema,
  ProductPluginLifecycleMutationResultSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import {
  SpaceExecutionSetupResponseSchema,
  SpaceExecutionSetupSchema,
} from "@outer/gate/contracts/space-messages"
import {
  ACCOUNT_SETTINGS_PATH,
  AccountSettingsChangeResultSchema,
  AccountSettingsSchema,
  AccountSettingsViewSchema,
} from "@outer/gate/contracts/account-settings"
import { seededAgent } from "#internal/agent-seed"
import type { SpaceExecutionDefaults } from "@outer/gate/contracts/execution-selection"
import { TaskTriggerTimeZoneSchema } from "@outer/gate/contracts/task-trigger"
import { SpaceDesignationsSchema } from "@outer/gate/contracts/space-refs"
import { SpaceExecutionSelectionPolicyProjectionSchema } from "@outer/gate/contracts/spaces"
import {
  GatewayProviderAuthStepResultSchema,
  GatewayProviderAuthUpdateResultSchema,
} from "@outer/gate/contracts/users-auth"
import {
  type UserSetupState,
  UserSetupStateSchema,
  USER_SETUP_SUBJECT,
} from "@outer/gate/contracts/user-setup"
import { makeWebCrypto } from "@outer/utils/web-crypto"
import {
  RECORDS_CHANGED_SPACES_SUBJECT,
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  RUNTIME_EVENT_SPACE_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schedule,
  Schema,
  Semaphore,
} from "effect"

import { OuterClientSetup } from "#internal/setup"
import {
  type OuterClientSetupUnavailable,
  type SetupCommand,
  SetupCommandSchema,
  type SetupGateStateSchema,
  type SetupMainSpace,
  type SetupProcessorsSnapshot,
  type SetupResult,
  SetupResultSchema,
  type SetupSignIn,
  setupUnavailable,
} from "#internal/setup-contract"

export {
  OUTER_SETUP_FLOW_VERSION,
  SetupCommandSchema,
  SetupMainSpaceSchema,
  SetupProcessorsSnapshotSchema,
  SetupResultSchema,
  setupUnavailable,
  type SetupCommand,
  type SetupMainSpace,
  type SetupProcessorsSnapshot,
  type SetupResult,
  type SetupSignIn,
  type SetupSignInCommand,
} from "#internal/setup-contract"
import * as Crypto from "@outer/utils/crypto"
import {
  type LiveEvent,
  personRecordsChanged,
  type SocketReadsSource,
  watchLiveChanges,
} from "#internal/records-changed"

export interface SetupLiveSource extends SocketReadsSource {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly subscribeResumed: (listener: () => void) => () => void
}

const SETUP_CHANGE_EVENTS: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  "runtime.configuration.updated",
  "runtime.plugin_runtime.started",
  "runtime.plugin_runtime.start_failed",
  "runtime.plugin_runtime.stopped",
  "fleet.computer_added",
  "fleet.computer_removed",
])

const SpaceDocumentsChangedSchema = Schema.Struct({
  documents: Schema.Literal(true),
})

const setupMayHaveChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  SETUP_CHANGE_EVENTS.has(event.type) ||
  (event.type === RUNTIME_EVENT_SPACE_CHANGED &&
    !Schema.is(SpaceDocumentsChangedSchema)(event.properties))

const setupStateChanged = (event: LiveEvent) =>
  personRecordsChanged(event, USER_SETUP_SUBJECT)

const accountMayHaveArrived = (event: LiveEvent) =>
  setupMayHaveChanged(event) ||
  personRecordsChanged(event, RECORDS_CHANGED_SPACES_SUBJECT)

const readSetupStateAgain = Schedule.min([
  Schedule.exponential(Duration.millis(250)),
  Schedule.spaced(Duration.seconds(5)),
])

export const makeSetupLayer = (
  invoke: (command: SetupCommand) => Promise<SetupResult>,
  live?: SetupLiveSource,
) =>
  Layer.effect(
    OuterClientSetup,
    Effect.gen(function* () {
      const watchers = new Set<Queue.Queue<void>>()
      const changed = () => {
        for (const watcher of watchers) Queue.offerUnsafe(watcher, undefined)
      }
      if (live !== undefined) {
        const releaseEvents = live.subscribe((event) => {
          if (setupMayHaveChanged(event)) changed()
        })
        const releaseResumed = live.subscribeResumed(changed)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releaseEvents()
            releaseResumed()
          }),
        )
      }
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<
        ResourceObserverPublisher<typeof SetupGateStateSchema.Encoded>
      >()
      let arriving = false
      const request = (command: SetupCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("60 seconds"),
          Effect.mapError(() => setupUnavailable("setup-unavailable")),
          Effect.flatMap((value) =>
            Schema.decodeUnknownEffect(SetupResultSchema)(value).pipe(
              Effect.mapError(() => setupUnavailable("response-malformed")),
            ),
          ),
          Effect.flatMap((result) =>
            result.kind === "failed"
              ? Effect.fail(result.failure)
              : Effect.succeed(result),
          ),
        )
      const state = (command: SetupCommand) =>
        request(command).pipe(
          Effect.flatMap((result) =>
            result.kind === "state"
              ? Effect.succeed(result.state)
              : Effect.fail(setupUnavailable("response-malformed")),
          ),
        )
      const gate = request({ kind: "state" }).pipe(
        Effect.flatMap((result) =>
          result.kind === "gate"
            ? Effect.succeed(result.gate)
            : Effect.fail(setupUnavailable("response-malformed")),
        ),
        Effect.tap((shown) =>
          Effect.sync(() => {
            arriving = shown.status === "arriving"
          }),
        ),
      )
      return {
        signInChanges: signInChangesOf(live),
        observeState: ({ publish, openArrivedMain }) =>
          Effect.gen(function* () {
            const changed =
              live === undefined
                ? Effect.never
                : yield* watchLiveChanges(
                    live,
                    (event) =>
                      setupStateChanged(event) ||
                      (arriving && accountMayHaveArrived(event)),
                  )
            const read = (show: typeof publish.live) =>
              Effect.gen(function* () {
                const shown = yield* gate
                yield* show(shown)
                if (shown.status === "arrived")
                  yield* openArrivedMain(shown.main)
              })
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                yield* read(publish.initial)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            while (true) {
              yield* changed
              yield* semaphore.withPermit(read(publish.live)).pipe(
                Effect.retry({
                  while: (failure) => failure.reason === "setup-unavailable",
                  schedule: readSetupStateAgain,
                }),
                Effect.ignore,
              )
            }
          }),
        updateState: (command) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              const next = yield* state({ kind: "update_state", command })
              yield* Effect.forEach(
                subscribers,
                (subscriber) => subscriber.live(next),
                { discard: true },
              )
              return next
            }),
          ),
        processorChanges: Effect.acquireRelease(
          Queue.dropping<void>(1).pipe(
            Effect.tap((watcher) => Effect.sync(() => watchers.add(watcher))),
          ),
          (watcher) => Effect.sync(() => watchers.delete(watcher)),
        ),
        processors: (command) =>
          request(command).pipe(
            Effect.flatMap((result) =>
              result.kind === "processors"
                ? Effect.succeed(result.snapshot)
                : Effect.fail(setupUnavailable("response-malformed")),
            ),
          ),
        main: (command) =>
          request(command).pipe(
            Effect.flatMap((result) =>
              result.kind === "main"
                ? Effect.succeed(result.main)
                : Effect.fail(setupUnavailable("response-malformed")),
            ),
          ),
        signIn: (command) =>
          request(command).pipe(
            Effect.flatMap((result) =>
              result.kind === "sign_in"
                ? Effect.succeed(result.signIn)
                : Effect.fail(setupUnavailable("response-malformed")),
            ),
          ),
      }
    }),
  )

export type SetupGatewayRequest = (input: {
  readonly method: "GET" | "POST" | "PUT" | "PATCH"
  readonly path: string
  readonly body?: unknown
}) => Promise<{ readonly status: number; readonly body: unknown }>

const GatewayRefusalBodySchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const UserResponseSchema = Schema.Struct({
  user: Schema.Struct({
    defaultSpaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
  }),
})

const SetupSpaceSchema = Schema.Struct({
  slug: Schema.String,
  displayName: Schema.String,
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
})
const SpaceListSchema = Schema.Struct({
  spaces: Schema.Array(SetupSpaceSchema),
})

const usersMe = "/gateway/v1/internal/users/me"
const SettingsJsonSchema = Schema.Record(Schema.String, Schema.Json)
type SettingsJson = typeof SettingsJsonSchema.Type
const decodeSettingsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(SettingsJsonSchema),
)
const decodeAccountSettings = Schema.decodeUnknownOption(AccountSettingsSchema)
const decodeTimeZone = Schema.decodeUnknownOption(TaskTriggerTimeZoneSchema)
const reportedTimeZone = () =>
  decodeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
const productPluginsPath = `${usersMe}/product-plugins`
const personNamePath = `${usersMe}/name`
const spacePath = (slug: string) =>
  `${usersMe}/spaces/${encodeURIComponent(slug)}`
const providerAuthPath = (providerId: string) =>
  `${usersMe}/auth/providers/${encodeURIComponent(providerId)}`

export function makeSetupGatewayCommand(input: {
  readonly request: SetupGatewayRequest
  readonly mainHere?: boolean
  readonly readExecutionSettings?: (
    space: string,
    models?: "all",
  ) => Promise<typeof SpaceExecutionSetupSchema.Type>
}) {
  const call = <A, I>(
    method: "GET" | "POST" | "PUT" | "PATCH",
    path: string,
    schema: Schema.Codec<A, I>,
    body?: unknown,
  ) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise(() =>
        input.request({
          method,
          path,
          ...(body === undefined ? {} : { body }),
        }),
      ).pipe(
        Effect.timeout("45 seconds"),
        Effect.mapError(() => setupUnavailable("setup-unavailable")),
      )
      if (response.status < 200 || response.status >= 300) {
        const message = Schema.decodeUnknownOption(GatewayRefusalBodySchema)(
          response.body,
        ).pipe(
          Option.map((refusal) => refusal.data.message),
          Option.getOrNull,
        )
        return yield* Effect.fail(
          setupUnavailable(
            response.status === 404
              ? "not-found"
              : response.status >= 400 && response.status < 500
                ? "request-refused"
                : response.status >= 500 && response.status < 600
                  ? "setup-unavailable"
                  : "response-malformed",
            message,
          ),
        )
      }
      return yield* Schema.decodeUnknownEffect(
        Schema.Struct({ ok: Schema.Literal(true), data: schema }),
      )(response.body).pipe(
        Effect.map((envelope) => envelope.data),
        Effect.mapError(() => setupUnavailable("response-malformed")),
      )
    })

  let lastProcessorStatus: ProcessorSetupStatus | undefined
  let mainSpaceSlug: string | undefined
  let lastPlugins: SetupProcessorsSnapshot["plugins"]
  const processors = (): Effect.Effect<
    ProcessorSetupStatus,
    OuterClientSetupUnavailable
  > =>
    call("GET", `${usersMe}/processor-setup`, ProcessorSetupStatusSchema).pipe(
      Effect.tap((status) =>
        Effect.sync(() => {
          lastProcessorStatus = status
        }),
      ),
    )

  const lifecycleBody = (reason: string) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto
      return {
        schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
        commandId: yield* crypto.randomUUIDv4,
        reason,
        occurredAt: DateTime.formatIso(yield* DateTime.now),
      }
    }).pipe(
      Effect.provideService(Crypto.Crypto, makeWebCrypto(globalThis.crypto)),
      Effect.mapError(() => setupUnavailable("setup-unavailable")),
    )

  const findMainIdentity = () =>
    Effect.gen(function* () {
      const user = yield* call("GET", usersMe, UserResponseSchema)
      const spaces = yield* call(
        "GET",
        "/gateway/v1/internal/spaces",
        SpaceListSchema,
      )
      const preferred = user.user.defaultSpaceSlug ?? null
      const space =
        spaces.spaces.find((item) => item.slug === preferred) ??
        spaces.spaces[0]
      mainSpaceSlug = space?.slug
      return space ?? null
    })

  const findMainSpaceSlug = () =>
    mainSpaceSlug === undefined
      ? findMainIdentity().pipe(Effect.map((space) => space?.slug ?? null))
      : Effect.succeed(mainSpaceSlug)

  const mainIdentity = () =>
    findMainIdentity().pipe(
      Effect.flatMap((space) =>
        space === null
          ? Effect.fail(
              setupUnavailable("not-found", "Your Space was not found."),
            )
          : Effect.succeed(space),
      ),
    )

  const prepareMainIdentity = () =>
    Effect.gen(function* () {
      const existing = yield* findMainIdentity()
      if (existing !== null) return existing
      const created = yield* call(
        "POST",
        `${usersMe}/spaces`,
        Schema.Struct({ space: Schema.NullOr(SetupSpaceSchema) }),
        { slug: "outer", displayName: "Outer" },
      )
      if (created.space === null)
        return yield* Effect.fail(
          setupUnavailable(
            "setup-unavailable",
            "Your Space could not be created.",
          ),
        )
      mainSpaceSlug = created.space.slug
      return created.space
    })

  const main = (
    includeModels = true,
    models?: "all",
  ): Effect.Effect<SetupMainSpace, OuterClientSetupUnavailable> =>
    Effect.gen(function* () {
      const space = yield* mainIdentity()
      if (!includeModels)
        return {
          slug: space.slug,
          name: space.displayName,
          avatar: space.spaceAvatar ?? null,
          color: space.spaceColor ?? null,
          execution: null,
        }
      const shared = input.readExecutionSettings
      const execution =
        shared === undefined
          ? yield* call(
              "GET",
              `${spacePath(space.slug)}/execution-settings${models === undefined ? "" : `?models=${models}`}`,
              SpaceExecutionSetupResponseSchema,
            )
          : yield* Effect.tryPromise(() => shared(space.slug, models)).pipe(
              Effect.timeout("45 seconds"),
              Effect.mapError(() => setupUnavailable("setup-unavailable")),
            )
      if (models === "all")
        return {
          slug: space.slug,
          name: space.displayName,
          avatar: space.spaceAvatar ?? null,
          color: space.spaceColor ?? null,
          execution,
        }
      const policy = yield* call(
        "GET",
        `${spacePath(space.slug)}/prompt-context`,
        Schema.Struct({
          executionSelectionPolicy:
            SpaceExecutionSelectionPolicyProjectionSchema,
        }),
      ).pipe(Effect.option)
      const selection = Option.getOrUndefined(policy)?.executionSelectionPolicy
      return {
        slug: space.slug,
        name: space.displayName,
        avatar: space.spaceAvatar ?? null,
        color: space.spaceColor ?? null,
        execution,
        ...(selection?.state === "available"
          ? { catalog: selection.catalog }
          : {}),
      }
    })

  const inMainSpace = (
    pluginId: string,
    action: "install" | "enable" | "disable",
    reason: string,
  ) =>
    Effect.gen(function* () {
      const slug = yield* findMainSpaceSlug()
      if (slug === null) return
      if (action === "disable") {
        const scoped = yield* call(
          "GET",
          `${productPluginsPath}?space=${encodeURIComponent(slug)}`,
          ProductPluginLifecycleSnapshotSchema,
        )
        if (
          !scoped.plugins.some(
            (plugin) => plugin.pluginId === pluginId && plugin.enabled,
          )
        )
          return
      }
      yield* call(
        "POST",
        `${productPluginsPath}/${encodeURIComponent(pluginId)}/${action}`,
        ProductPluginLifecycleMutationResultSchema,
        { ...(yield* lifecycleBody(reason)), space: slug },
      )
    })

  const productCatalog = () =>
    Effect.gen(function* () {
      const slug = yield* findMainSpaceSlug()
      if (slug === null)
        return yield* call(
          "GET",
          productPluginsPath,
          ProductPluginLifecycleSnapshotSchema,
        )
      const [account, scoped] = yield* Effect.all(
        [
          call("GET", productPluginsPath, ProductPluginLifecycleSnapshotSchema),
          call(
            "GET",
            `${productPluginsPath}?space=${encodeURIComponent(slug)}`,
            ProductPluginLifecycleSnapshotSchema,
          ),
        ],
        { concurrency: 2 },
      ).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            mainSpaceSlug = undefined
          }),
        ),
      )
      return {
        ...scoped,
        plugins: scoped.plugins.map((plugin) =>
          plugin.role !== "space"
            ? (account.plugins.find(
                (entry) => entry.pluginId === plugin.pluginId,
              ) ?? plugin)
            : plugin,
        ),
      }
    })

  const snapshot = (
    status?: ProcessorSetupStatus,
  ): Effect.Effect<SetupProcessorsSnapshot, OuterClientSetupUnavailable> =>
    Effect.gen(function* () {
      const product = yield* productCatalog()
      const plugins = product.plugins
      return {
        status:
          status ??
          (lastProcessorStatus !== undefined &&
          plugins.some((plugin) => plugin.download?.state === "downloading")
            ? lastProcessorStatus
            : yield* processors()),
        imported: null,
        plugins: {
          catalog: {
            version: 1 as const,
            installed: plugins
              .filter((plugin) => plugin.installed)
              .map((plugin) => plugin.pluginId),
            categories: [],
            sections: [
              {
                id: "product",
                label: product.productName,
                plugins: plugins.map((plugin) => ({
                  id: plugin.pluginId,
                  name: plugin.displayName || plugin.pluginId,
                  description: plugin.description ?? "",
                  image: plugin.image,
                  monogram: (plugin.displayName || plugin.pluginId)
                    .slice(0, 2)
                    .toUpperCase(),
                  categories: [plugin.role === "agent" ? "agents" : "space"],
                })),
              },
            ],
          },
          defaults: plugins
            .filter((plugin) => plugin.default)
            .map((plugin) => plugin.pluginId),
          selected: plugins
            .filter((plugin) => plugin.preselected)
            .map((plugin) => plugin.pluginId),
          downloading: plugins
            .filter((plugin) => plugin.download?.state === "downloading")
            .map((plugin) => plugin.pluginId),
          installing: [
            ...new Set(
              plugins.flatMap((plugin) =>
                plugin.download?.state === "downloading" &&
                plugin.download.installingPluginId
                  ? [plugin.download.installingPluginId]
                  : [],
              ),
            ),
          ],
          installationMessage:
            plugins.find(
              (plugin) =>
                plugin.download?.state === "downloading" &&
                plugin.download.message !== null,
            )?.download?.message ?? undefined,
          installationProgress: plugins.flatMap((plugin) =>
            plugin.download?.state === "downloading" && plugin.download.phase
              ? [
                  {
                    pluginId: plugin.pluginId,
                    installingPluginId: plugin.download.installingPluginId,
                    phase: plugin.download.phase,
                    prepared: plugin.download.prepared === true,
                  },
                ]
              : [],
          ),
          failures: plugins
            .filter(
              (plugin) =>
                plugin.download?.state === "failed" &&
                plugin.download.retryOffered,
            )
            .map((plugin) => ({
              pluginId: plugin.pluginId,
              message:
                plugin.download?.message ?? "Installation failed. Try again.",
            })),
          ...(product.marketplaces === undefined
            ? {}
            : { marketplaces: product.marketplaces }),
          started: plugins.some(
            (plugin) => plugin.installed || plugin.download !== null,
          ),
        },
      }
    }).pipe(
      Effect.tap((snapshot) =>
        Effect.sync(() => {
          lastPlugins = snapshot.plugins
        }),
      ),
    )

  let landed = input.mainHere === true
  let accountSpaceSeen = false
  const accountSpaceHere = Effect.suspend(() =>
    accountSpaceSeen
      ? Effect.succeed(true)
      : call("GET", personNamePath, Schema.Unknown).pipe(
          Effect.as(true),
          Effect.catchIf(
            (failure) => failure.reason === "not-found",
            () => Effect.succeed(false),
          ),
          Effect.tap((here) =>
            Effect.sync(() => {
              accountSpaceSeen = here
            }),
          ),
        ),
  )
  const arrivedMainSlug = call("GET", usersMe, UserResponseSchema).pipe(
    Effect.map(({ user }) => user.defaultSpaceSlug ?? undefined),
  )
  const accountArriving = {
    kind: "gate" as const,
    gate: { status: "arriving" as const },
  }

  let timeZoneReported = false
  let timeZoneReporting = false
  const reportTimeZoneWhenUnset = Effect.gen(function* () {
    if (timeZoneReported) return
    const view = yield* call(
      "GET",
      `${usersMe}/account-settings`,
      AccountSettingsViewSchema,
    )
    const content = view.files.find(
      (file) => file.path === ACCOUNT_SETTINGS_PATH,
    )?.content
    const json =
      content === undefined
        ? Option.some<SettingsJson>({})
        : decodeSettingsJson(content)
    const settings = Option.flatMap(json, decodeAccountSettings)
    const timeZone = reportedTimeZone()
    if (
      Option.isNone(json) ||
      Option.isNone(settings) ||
      settings.value.timeZone !== undefined ||
      Option.isNone(timeZone)
    ) {
      timeZoneReported = true
      return
    }
    yield* call(
      "PUT",
      `${usersMe}/account-settings`,
      AccountSettingsChangeResultSchema,
      {
        ...(view.versionId === null ? {} : { baseVersionId: view.versionId }),
        files: [
          {
            path: ACCOUNT_SETTINGS_PATH,
            content: `${JSON.stringify({ ...json.value, timeZone: timeZone.value }, null, 2)}\n`,
          },
        ],
      },
    )
    timeZoneReported = true
  }).pipe(Effect.catch(() => Effect.void))

  const seedAccountSettings = (
    spaceSlug: string,
    chosen: SpaceExecutionDefaults | null = null,
  ) =>
    Effect.gen(function* () {
      const view = yield* call(
        "GET",
        `${usersMe}/account-settings`,
        AccountSettingsViewSchema,
      )
      const content = view.files.find(
        (file) => file.path === ACCOUNT_SETTINGS_PATH,
      )?.content
      const json: SettingsJson = Option.getOrElse(
        content === undefined ? Option.none() : decodeSettingsJson(content),
        () => ({}),
      )
      const settings = Option.getOrUndefined(decodeAccountSettings(json))
      const timeZone =
        settings?.timeZone === undefined
          ? Option.getOrUndefined(reportedTimeZone())
          : undefined
      const setup =
        Object.keys(settings?.agents ?? {}).length > 0
          ? undefined
          : yield* call(
              "GET",
              `${usersMe}/spaces/${encodeURIComponent(spaceSlug)}/execution-settings?models=all`,
              SpaceExecutionSetupResponseSchema,
            )
      const agent =
        setup === undefined
          ? undefined
          : seededAgent({
              name: "Default",
              setup: chosen === null ? setup : { ...setup, defaults: chosen },
            })
      if (agent === undefined && timeZone === undefined) return undefined
      const seeded: SettingsJson = { ...json }
      if (agent !== undefined)
        Object.assign(seeded, { agents: { default: agent } })
      if (timeZone !== undefined) Object.assign(seeded, { timeZone })
      yield* call(
        "PUT",
        `${usersMe}/account-settings`,
        AccountSettingsChangeResultSchema,
        {
          ...(view.versionId === null ? {} : { baseVersionId: view.versionId }),
          files: [
            {
              path: ACCOUNT_SETTINGS_PATH,
              content: `${JSON.stringify(seeded, null, 2)}\n`,
            },
          ],
        },
      )
      if (agent === undefined) return undefined
      return yield* call(
        "POST",
        `${usersMe}/spaces/${encodeURIComponent(spaceSlug)}/execution-settings`,
        SpaceExecutionSetupResponseSchema,
        { kind: "set_agent", agentId: "default" },
      )
    })

  const run = (
    command: SetupCommand,
  ): Effect.Effect<SetupResult, OuterClientSetupUnavailable> =>
    Effect.gen(function* () {
      switch (command.kind) {
        case "state": {
          const state = yield* call(
            "GET",
            `${usersMe}/setup`,
            UserSetupStateSchema,
          )
          if (state.status === "pending")
            return (yield* accountSpaceHere)
              ? { kind: "gate" as const, gate: state }
              : accountArriving
          const arrivedMain = landed ? undefined : yield* arrivedMainSlug
          if (
            !landed &&
            arrivedMain === undefined &&
            !(yield* accountSpaceHere)
          )
            return accountArriving
          landed = true
          if (!timeZoneReported && !timeZoneReporting) {
            timeZoneReporting = true
            yield* Effect.forkDetach(
              reportTimeZoneWhenUnset.pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    timeZoneReporting = false
                  }),
                ),
              ),
            )
          }
          return {
            kind: "gate" as const,
            gate:
              arrivedMain === undefined
                ? state
                : { status: "arrived" as const, main: arrivedMain },
          }
        }
        case "update_state": {
          if (command.command.kind === "complete") {
            const space = yield* mainIdentity()
            yield* call(
              "PUT",
              `${usersMe}/bots/${encodeURIComponent(space.slug)}`,
              SpaceDesignationsSchema,
              {
                main: true,
                look: {
                  agentName: space.displayName,
                  avatar: space.spaceAvatar ?? null,
                  color: space.spaceColor ?? null,
                },
              },
            )
            yield* seedAccountSettings(space.slug).pipe(
              Effect.catch(() => Effect.void),
            )
          }
          const state: UserSetupState = yield* call(
            "POST",
            `${usersMe}/setup`,
            UserSetupStateSchema,
            command.command,
          )
          landed = true
          return { kind: "state" as const, state }
        }
        case "processors":
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(),
          }
        case "refresh_marketplaces":
          yield* call(
            "POST",
            `${productPluginsPath}/marketplaces/refresh`,
            ProductPluginLifecycleSnapshotSchema,
          )
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        case "import_accounts": {
          const result = yield* call(
            "POST",
            `${usersMe}/processor-setup/import`,
            ProcessorSetupImportResultSchema,
            { source: command.source },
          )
          lastProcessorStatus = result.status
          return {
            kind: "processors" as const,
            snapshot: {
              status: result.status,
              ...(lastPlugins === undefined ? {} : { plugins: lastPlugins }),
              imported: {
                importedProviderIds: result.importedProviderIds,
                skipped: result.skipped,
              },
            },
          }
        }
        case "download_plugins": {
          const catalog = yield* productCatalog()
          const selected = command.pluginIds.map((id) =>
            catalog.plugins.find((plugin) => plugin.pluginId === id),
          )
          if (selected.some((plugin) => !plugin))
            return yield* Effect.fail(
              setupUnavailable(
                "request-refused",
                "Choose plugins from this catalog.",
              ),
            )
          const space = catalog.space ?? (yield* prepareMainIdentity()).slug
          for (const scope of ["account", "space"] as const) {
            const pluginIds = selected
              .filter(
                (plugin) =>
                  scope === "space" ||
                  (plugin?.role !== "space" && plugin?.installed !== true),
              )
              .map((plugin) => plugin!.pluginId)
            if (pluginIds.length === 0) continue
            yield* call(
              "POST",
              `${productPluginsPath}/downloads`,
              ProductPluginLifecycleSnapshotSchema,
              {
                schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
                occurredAt: DateTime.formatIso(yield* DateTime.now),
                ...(scope === "space" ? { space } : {}),
                pluginIds,
              },
            )
          }
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(),
          }
        }
        case "set_plugin_enabled": {
          const current = yield* processors()
          const entry = current.processors.find(
            (item) => item.pluginId === command.pluginId,
          )
          if (!entry) return yield* Effect.fail(setupUnavailable("not-found"))
          const reason = command.enabled
            ? "Turned on during setup"
            : "Turned off during setup"
          const action = command.enabled ? "enable" : "disable"
          yield* call(
            "POST",
            `${productPluginsPath}/${encodeURIComponent(entry.pluginId)}/${action}`,
            ProductPluginLifecycleMutationResultSchema,
            yield* lifecycleBody(reason),
          )
          yield* inMainSpace(entry.pluginId, action, reason)
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        }
        case "install_plugin": {
          yield* call(
            "POST",
            `${productPluginsPath}/${encodeURIComponent(command.pluginId)}/install`,
            ProductPluginLifecycleMutationResultSchema,
            yield* lifecycleBody("Added during setup"),
          )
          yield* inMainSpace(command.pluginId, "install", "Added during setup")
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        }
        case "retry_download":
          yield* call(
            "POST",
            `${usersMe}/runtime-packs/action`,
            Schema.Unknown,
            {
              capability: { kind: "plugin", pluginId: command.pluginId },
              packId: command.packId,
              entrypoint: command.entrypoint,
              action: "reconcile",
            },
          )
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        case "connect_token":
          yield* call(
            "PUT",
            `${providerAuthPath(command.providerId)}/token`,
            GatewayProviderAuthUpdateResultSchema,
            { token: command.token },
          )
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        case "connect_api_key":
          yield* call(
            "PUT",
            `${providerAuthPath(command.providerId)}/api-key`,
            GatewayProviderAuthUpdateResultSchema,
            { apiKey: command.apiKey },
          )
          return {
            kind: "processors" as const,
            snapshot: yield* snapshot(yield* processors()),
          }
        case "start_sign_in":
        case "poll_sign_in": {
          const result = yield* call(
            "POST",
            `${providerAuthPath(command.providerId)}/oauth/${command.kind === "start_sign_in" ? "authorize" : "callback"}`,
            GatewayProviderAuthStepResultSchema,
            command.kind === "poll_sign_in"
              ? { loginId: command.loginId }
              : undefined,
          )
          const signIn: SetupSignIn = {
            providerId: command.providerId,
            step: result.step,
            ...(result.step.state === "success"
              ? { processors: yield* snapshot(yield* processors()) }
              : {}),
          }
          return { kind: "sign_in" as const, signIn }
        }
        case "cancel_sign_in": {
          yield* call(
            "POST",
            `${providerAuthPath(command.providerId)}/oauth/cancel`,
            GatewayProviderAuthUpdateResultSchema,
            { loginId: command.loginId },
          )
          const signIn: SetupSignIn = {
            providerId: command.providerId,
            step: null,
          }
          return { kind: "sign_in" as const, signIn }
        }
        case "main":
          return {
            kind: "main" as const,
            main: yield* main(command.includeModels, command.models),
          }
        case "save_main":
          if (command.patch !== null)
            yield* call(
              "PATCH",
              spacePath(command.slug),
              Schema.Unknown,
              command.patch,
            )
          return {
            kind: "main" as const,
            main: yield* main(command.includeModels),
          }
        case "set_main_plugins":
          return yield* Effect.fail(
            setupUnavailable(
              "request-refused",
              "This gateway does not support bot plugin selection yet.",
            ),
          )
        case "set_main_agent_order":
          return yield* Effect.fail(
            setupUnavailable(
              "request-refused",
              "This gateway does not support agent ordering yet.",
            ),
          )
        case "set_person_name":
          yield* call("PUT", personNamePath, Schema.Unknown, {
            name: command.name,
          })
          return { kind: "main" as const, main: yield* main() }
        case "set_agent_dictation": {
          const view = yield* call(
            "GET",
            `${usersMe}/account-settings`,
            AccountSettingsViewSchema,
          )
          const content = view.files.find(
            (file) => file.path === ACCOUNT_SETTINGS_PATH,
          )?.content
          const json: SettingsJson = Option.getOrElse(
            content === undefined ? Option.none() : decodeSettingsJson(content),
            () => ({}),
          )
          const agents = Option.getOrUndefined(
            decodeAccountSettings(json),
          )?.agents
          const agentId =
            agents?.["default"] === undefined
              ? Object.keys(agents ?? {})[0]
              : "default"
          const agent = agentId === undefined ? undefined : agents?.[agentId]
          if (agentId !== undefined && agent !== undefined)
            yield* call(
              "PUT",
              `${usersMe}/account-settings`,
              AccountSettingsChangeResultSchema,
              {
                ...(view.versionId === null
                  ? {}
                  : { baseVersionId: view.versionId }),
                files: [
                  {
                    path: ACCOUNT_SETTINGS_PATH,
                    content: `${JSON.stringify(
                      {
                        ...json,
                        agents: {
                          ...agents,
                          [agentId]: {
                            ...agent,
                            dictation: { service: command.service },
                          },
                        },
                      },
                      null,
                      2,
                    )}\n`,
                  },
                ],
              },
            )
          return { kind: "main" as const, main: yield* main(false) }
        }
        case "set_main_defaults": {
          const agentBound = yield* seedAccountSettings(
            command.slug,
            command.defaults,
          ).pipe(Effect.catch(() => Effect.succeed(undefined)))
          if (agentBound === undefined)
            yield* call(
              "POST",
              `${spacePath(command.slug)}/execution-settings`,
              SpaceExecutionSetupResponseSchema,
              { kind: "set_defaults", defaults: command.defaults },
            )
          return { kind: "main" as const, main: yield* main() }
        }
        default:
          return yield* Effect.die(command satisfies never)
      }
    })

  return (value: unknown): Effect.Effect<SetupResult> =>
    Schema.decodeUnknownEffect(SetupCommandSchema, {
      onExcessProperty: "error",
    })(value).pipe(
      Effect.mapError(() => setupUnavailable("request-refused")),
      Effect.flatMap(run),
      Effect.catch((failure: OuterClientSetupUnavailable) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}
