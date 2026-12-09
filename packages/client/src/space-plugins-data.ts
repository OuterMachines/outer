import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX,
  RUNTIME_EVENT_SPACE_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  type SpacePlugins,
  SpacePluginsSchema,
} from "@outer/gate/contracts/user-plugins"
import { Context, Effect, Layer, Option, Schema, Scope } from "effect"
import type { ClientGatewayFetch } from "#internal/gateway-request"
import { PluginSettingValueSchema } from "#internal/plugins-contract"
import {
  type LiveChangeSource,
  type LiveEvent,
  personRecordsChangedWhere,
  watchLiveChanges,
} from "#internal/records-changed"

export const SpacePluginsInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: Schema.NonEmptyString,
})
export type SpacePluginsInput = typeof SpacePluginsInputSchema.Type

export const SpacePluginChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("account"),
    accountId: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("settings"),
    values: Schema.Record(Schema.String, PluginSettingValueSchema),
  }),
])
export type SpacePluginChange = typeof SpacePluginChangeSchema.Type

export const SpacePluginsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), space: Schema.NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("change"),
    space: Schema.NonEmptyString,
    pluginId: Schema.NonEmptyString,
    change: SpacePluginChangeSchema,
  }),
])
export type SpacePluginsCommand = typeof SpacePluginsCommandSchema.Type

export const SpacePluginsUnavailableSchema = Schema.TaggedStruct(
  "SpacePluginsUnavailable",
  { message: Schema.NullOr(Schema.String) },
)
export type SpacePluginsUnavailable = typeof SpacePluginsUnavailableSchema.Type
export const spacePluginsUnavailable = (
  message: string | null = null,
): SpacePluginsUnavailable => ({ _tag: "SpacePluginsUnavailable", message })

export const SpacePluginsResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("success"), view: SpacePluginsSchema }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: SpacePluginsUnavailableSchema,
  }),
])
export type SpacePluginsResult = typeof SpacePluginsResultSchema.Type

export class OuterClientSpacePlugins extends Context.Service<
  OuterClientSpacePlugins,
  {
    readonly command: (
      command: SpacePluginsCommand,
    ) => Effect.Effect<SpacePlugins, SpacePluginsUnavailable>
    readonly changes: Effect.Effect<
      Effect.Effect<void> | undefined,
      never,
      Scope.Scope
    >
  }
>()("@outer/client/OuterClientSpacePlugins") {}

const SpaceDocumentsChangedSchema = Schema.Struct({
  documents: Schema.Literal(true),
})

const spacePluginsMayHaveChanged = (event: LiveEvent) =>
  event.type === "runtime.configuration.updated" ||
  (event.type === RUNTIME_EVENT_SPACE_CHANGED &&
    !Schema.is(SpaceDocumentsChangedSchema)(event.properties)) ||
  personRecordsChangedWhere(event, (subject) =>
    subject.startsWith(RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX),
  )

export const makeSpacePluginsLayer = (
  invoke: (command: SpacePluginsCommand) => Promise<SpacePluginsResult>,
  live?: LiveChangeSource,
) =>
  Layer.succeed(OuterClientSpacePlugins, {
    command: (command) =>
      Effect.tryPromise(() => invoke(command)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SpacePluginsResultSchema)),
        Effect.mapError(() => spacePluginsUnavailable()),
        Effect.flatMap((result) =>
          result.kind === "success"
            ? Effect.succeed(result.view)
            : Effect.fail(result.failure),
        ),
      ),
    changes:
      live === undefined
        ? Effect.succeed(undefined)
        : watchLiveChanges(live, spacePluginsMayHaveChanged),
  })

const sameSpacePlugins = Schema.toEquivalence(SpacePluginsSchema)
const encodeSpacePlugins = Schema.encodeSync(SpacePluginsSchema)

export const SpacePluginsResource = Resource.define({
  id: "settings.space-plugins",
  input: SpacePluginsInputSchema,
  value: SpacePluginsSchema,
  failure: SpacePluginsUnavailableSchema,
  requires: [OuterClientSpacePlugins] as const,
  key: { codec: Schema.String, select: (input) => input.space },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: SpacePluginsInput
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpacePluginsSchema.Encoded
    >
  }): Effect.Effect<
    void,
    SpacePluginsUnavailable,
    OuterClientSpacePlugins | Scope.Scope
  > =>
    Effect.gen(function* () {
      const plugins = yield* OuterClientSpacePlugins
      const changed = yield* plugins.changes
      const read = plugins.command({ kind: "read", space: input.input.space })
      let shown = yield* read
      yield* input.publish.initial(encodeSpacePlugins(shown))
      yield* input.publish.drain
      if (changed === undefined) return yield* Effect.never
      return yield* Effect.forever(
        Effect.gen(function* () {
          yield* changed
          const next = yield* read.pipe(Effect.option)
          if (Option.isNone(next) || sameSpacePlugins(shown, next.value)) return
          shown = next.value
          yield* input.publish.live(encodeSpacePlugins(shown))
        }),
      )
    }),
})

const SpacePluginChangeInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: Schema.NonEmptyString,
  pluginId: Schema.NonEmptyString,
  change: SpacePluginChangeSchema,
})

export const SpacePluginChangeAction = Action.define({
  id: "space-plugins.change",
  input: SpacePluginChangeInputSchema,
  success: SpacePluginsSchema,
  failure: SpacePluginsUnavailableSchema,
  requires: [OuterClientSpacePlugins],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label: failure.message ?? "The plugin's setting could not be saved.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      return yield* (yield* OuterClientSpacePlugins).command({
        kind: "change",
        space: input.space,
        pluginId: input.pluginId,
        change: input.change,
      })
    }),
})

const pluginsPath = "/gateway/v1/internal/users/me/plugins"

const RefusalSchema = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
})

const refusalMessage = (body: unknown) =>
  Option.match(Schema.decodeUnknownOption(RefusalSchema)(body), {
    onNone: () => null,
    onSome: (refusal) => refusal.error.message.replace(/^[a-z_]+: /u, ""),
  })

export const makeSpacePluginsGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const send = (request: {
    readonly method: "GET" | "POST" | "PUT"
    readonly path: string
    readonly body?: unknown
  }) =>
    Effect.tryPromise((signal) => input.request({ ...request, signal })).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(() => spacePluginsUnavailable()),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(spacePluginsUnavailable(refusalMessage(response.body))),
      ),
    )
  const read = (space: string) =>
    send({
      method: "GET",
      path: `${pluginsPath}/spaces/${encodeURIComponent(space)}`,
    }).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: SpacePluginsSchema }),
        ),
      ),
      Effect.map((envelope) => envelope.data),
      Effect.mapError((failure) =>
        failure._tag === "SpacePluginsUnavailable"
          ? failure
          : spacePluginsUnavailable(),
      ),
    )
  return (value: SpacePluginsCommand): Effect.Effect<SpacePluginsResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        SpacePluginsCommandSchema,
        { onExcessProperty: "error" },
      )(value).pipe(Effect.mapError(() => spacePluginsUnavailable()))
      if (command.kind === "change") {
        const plugin = `${pluginsPath}/${encodeURIComponent(command.pluginId)}`
        yield* command.change.kind === "account"
          ? send({
              method: "POST",
              path: `${plugin}/accounts`,
              body: {
                action: "choose_for_space",
                space: command.space,
                accountId: command.change.accountId,
              },
            })
          : send({
              method: "PUT",
              path: `${plugin}/settings`,
              body: { space: command.space, settings: command.change.values },
            })
      }
      return { kind: "success" as const, view: yield* read(command.space) }
    }).pipe(
      Effect.catch((failure) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}
