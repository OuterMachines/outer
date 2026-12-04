import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  GatewayProviderAuthListResultSchema,
  GatewayProviderAuthStepResultSchema,
  GatewayProviderAuthStepSchema,
  GatewayProviderAuthUpdateResultSchema,
} from "@outer/gate/contracts/users-auth"
import {
  ACCOUNT_SETTINGS_PATH,
  AccountAgentsSchema,
  AccountSettingsChangeResultSchema,
  AccountSettingsSchema,
  AccountSettingsViewSchema,
} from "@outer/gate/contracts/account-settings"
import { Context, Effect, Layer, Option, Schema, Scope } from "effect"
import type { Mutable } from "effect/Types"
import type {
  ClientGatewayFetch,
  ClientGatewayRequest,
} from "#internal/gateway-request"
import {
  publishIdleSignInWatch,
  type SignInChanges,
  signInChangesOf,
  watchDeviceCodeSignIn,
} from "#internal/device-code-watch"
import type { LiveChangeSource } from "#internal/records-changed"

export const ProviderConnectionCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({
    kind: Schema.Literal("connect_api_key"),
    providerId: Schema.NonEmptyString,
    apiKey: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("connect_token"),
    providerId: Schema.NonEmptyString,
    token: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("disconnect"),
    providerId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("authorize"),
    providerId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("authorization_reply"),
    providerId: Schema.NonEmptyString,
    loginId: Schema.NonEmptyString,
    value: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel_authorization"),
    providerId: Schema.NonEmptyString,
    loginId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_connection"),
    providerId: Schema.NonEmptyString,
    connectionId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("save_agents"),
    agents: AccountAgentsSchema,
  }),
])
export type ProviderConnectionCommand =
  typeof ProviderConnectionCommandSchema.Type
export const ProviderConnectionsSnapshotSchema = Schema.Struct({
  providers: GatewayProviderAuthListResultSchema.fields.providers,
  agents: Schema.optional(AccountAgentsSchema),
  authorization: Schema.optional(
    Schema.Struct({
      providerId: Schema.String,
      step: GatewayProviderAuthStepSchema,
    }),
  ),
})
export type ProviderConnectionsSnapshot =
  typeof ProviderConnectionsSnapshotSchema.Type
export const ProviderConnectionsUnavailableSchema = Schema.TaggedStruct(
  "ProviderConnectionsUnavailable",
  {
    reason: Schema.Literals(["unavailable", "refused"]),
    redacted: Schema.Literal(true),
  },
)
export const providerConnectionsUnavailable = (
  reason: (typeof ProviderConnectionsUnavailableSchema.Type)["reason"],
) =>
  ({ _tag: "ProviderConnectionsUnavailable", reason, redacted: true }) as const
export const ProviderConnectionResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    snapshot: ProviderConnectionsSnapshotSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: ProviderConnectionsUnavailableSchema,
  }),
])
export type ProviderConnectionResult =
  typeof ProviderConnectionResultSchema.Type

export class OuterClientProviderConnections extends Context.Service<
  OuterClientProviderConnections,
  {
    readonly command: (
      command: ProviderConnectionCommand,
    ) => Effect.Effect<
      ProviderConnectionsSnapshot,
      typeof ProviderConnectionsUnavailableSchema.Type
    >
    readonly signInChanges?: SignInChanges
  }
>()("@outer/client/OuterClientProviderConnections") {}

export const makeProviderConnectionsLayer = (
  invoke: (
    command: ProviderConnectionCommand,
  ) => Promise<ProviderConnectionResult>,
  live?: LiveChangeSource,
) =>
  Layer.succeed(OuterClientProviderConnections, {
    signInChanges: signInChangesOf(live),
    command: (command) =>
      Effect.tryPromise(() => invoke(command)).pipe(
        Effect.mapError(() => providerConnectionsUnavailable("unavailable")),
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(ProviderConnectionResultSchema)(
            value,
          ).pipe(
            Effect.mapError(() => providerConnectionsUnavailable("refused")),
          ),
        ),
        Effect.flatMap((result) =>
          result.kind === "success"
            ? Effect.succeed(result.snapshot)
            : Effect.fail(result.failure),
        ),
      ),
  })

const providerAuthPath = "/gateway/v1/internal/users/me/auth/providers"
const accountSettingsPath = "/gateway/v1/internal/users/me/account-settings"
const SettingsJsonSchema = Schema.Record(Schema.String, Schema.Json)
type SettingsJson = typeof SettingsJsonSchema.Type
const decodeSettingsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(SettingsJsonSchema),
)
const decodeAccountSettings = Schema.decodeUnknownOption(AccountSettingsSchema)

export const makeProviderConnectionsGatewayCommand = (input: {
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
      Effect.timeout("30 seconds"),
      Effect.mapError(() => providerConnectionsUnavailable("unavailable")),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(
              providerConnectionsUnavailable(
                response.status >= 500 ? "unavailable" : "refused",
              ),
            ),
      ),
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        )(body).pipe(
          Effect.mapError(() => providerConnectionsUnavailable("refused")),
        ),
      ),
      Effect.map((envelope) => envelope.data),
    )
  return (
    value: ProviderConnectionCommand,
  ): Effect.Effect<ProviderConnectionResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        ProviderConnectionCommandSchema,
        { onExcessProperty: "error" },
      )(value).pipe(
        Effect.mapError(() => providerConnectionsUnavailable("refused")),
      )
      let authorization: ProviderConnectionsSnapshot["authorization"]
      const settingsFile = Effect.gen(function* () {
        const view = yield* call(accountSettingsPath, AccountSettingsViewSchema)
        const content = view.files.find(
          (file) => file.path === ACCOUNT_SETTINGS_PATH,
        )?.content
        const json: SettingsJson = Option.getOrElse(
          content === undefined ? Option.none() : decodeSettingsJson(content),
          () => ({}),
        )
        return { view, json }
      })
      if (command.kind === "save_agents") {
        const { view, json } = yield* settingsFile
        const result = yield* call(
          accountSettingsPath,
          AccountSettingsChangeResultSchema,
          "PUT",
          {
            ...(view.versionId === null
              ? {}
              : { baseVersionId: view.versionId }),
            files: [
              {
                path: ACCOUNT_SETTINGS_PATH,
                content: `${JSON.stringify({ ...json, agents: command.agents }, null, 2)}\n`,
              },
            ],
          },
        )
        if (!result.applied || result.refused.length > 0)
          return yield* Effect.fail(providerConnectionsUnavailable("refused"))
      } else if (command.kind !== "list") {
        const path = `${providerAuthPath}/${encodeURIComponent(command.providerId)}`
        switch (command.kind) {
          case "connect_api_key":
            yield* call(
              `${path}/api-key`,
              GatewayProviderAuthUpdateResultSchema,
              "PUT",
              { apiKey: command.apiKey },
            )
            break
          case "connect_token":
            yield* call(
              `${path}/token`,
              GatewayProviderAuthUpdateResultSchema,
              "PUT",
              { token: command.token },
            )
            break
          case "disconnect":
            yield* call(path, GatewayProviderAuthUpdateResultSchema, "DELETE")
            break
          case "delete_connection":
            yield* call(
              `${path}?connectionId=${encodeURIComponent(command.connectionId)}`,
              GatewayProviderAuthUpdateResultSchema,
              "DELETE",
            )
            break
          case "cancel_authorization":
            yield* call(
              `${path}/oauth/cancel`,
              GatewayProviderAuthUpdateResultSchema,
              "POST",
              { loginId: command.loginId },
            )
            break
          case "authorize":
          case "authorization_reply": {
            const result = yield* call(
              `${path}/oauth/${command.kind === "authorize" ? "authorize" : "callback"}`,
              GatewayProviderAuthStepResultSchema,
              "POST",
              command.kind === "authorization_reply"
                ? {
                    loginId: command.loginId,
                    ...(command.value === undefined
                      ? {}
                      : { value: command.value }),
                  }
                : undefined,
            )
            authorization = {
              providerId: command.providerId,
              step: result.step,
            }
            break
          }
        }
      }
      const snapshot = yield* call(
        providerAuthPath,
        GatewayProviderAuthListResultSchema,
      )
      const settings = yield* settingsFile.pipe(
        Effect.map(({ json }) => decodeAccountSettings(json)),
        Effect.orElseSucceed(() => Option.none()),
      )
      const result: Mutable<ProviderConnectionsSnapshot> = { ...snapshot }
      if (Option.isSome(settings)) {
        if (settings.value.agents !== undefined)
          result.agents = settings.value.agents
      }
      if (authorization) result.authorization = authorization
      return { kind: "success" as const, snapshot: result }
    }).pipe(
      Effect.catch((failure) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}

export const ProviderConnectionsResource = Resource.define({
  id: "settings.provider-connections",
  input: Schema.Struct({ refreshKey: Schema.optional(Schema.String) }),
  value: ProviderConnectionsSnapshotSchema,
  failure: ProviderConnectionsUnavailableSchema,
  requires: [OuterClientProviderConnections] as const,
  key: { codec: Schema.String, select: (input) => input.refreshKey ?? "user" },
  mode: "request",
  refreshOn: "none",
  acquire: () =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const service = yield* OuterClientProviderConnections
      return yield* service.command({ kind: "list" })
    }),
})

export const ProviderConnectionAction = Action.define({
  id: "settings.provider-connection.update",
  input: ProviderConnectionCommandSchema,
  success: ProviderConnectionsSnapshotSchema,
  failure: ProviderConnectionsUnavailableSchema,
  requires: [OuterClientProviderConnections],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "The connection could not be updated. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientProviderConnections, (service) =>
      service.command(input),
    ),
})

export const ProviderSignInAction = Action.define({
  id: "settings.provider-connection.sign-in",
  input: ProviderConnectionCommandSchema,
  success: ProviderConnectionsSnapshotSchema,
  failure: ProviderConnectionsUnavailableSchema,
  requires: [OuterClientProviderConnections],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "Sign-in could not continue. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientProviderConnections, (service) =>
      service.command(input),
    ),
})

export const ProviderSignInWatchInputSchema = Schema.Struct({
  providerId: Schema.NullOr(Schema.NonEmptyString),
  loginId: Schema.NullOr(Schema.NonEmptyString),
  expiresAt: Schema.NullOr(Schema.String),
})
export type ProviderSignInWatchInput =
  typeof ProviderSignInWatchInputSchema.Type

export const ProviderSignInWatchResource = Resource.define({
  id: "settings.provider-connection.sign-in-watch",
  input: ProviderSignInWatchInputSchema,
  value: Schema.NullOr(ProviderConnectionsSnapshotSchema),
  failure: ProviderConnectionsUnavailableSchema,
  requires: [OuterClientProviderConnections] as const,
  key: {
    codec: Schema.String,
    select: ({ providerId, loginId }) =>
      providerId === null || loginId === null
        ? "idle"
        : JSON.stringify([providerId, loginId]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: ProviderSignInWatchInput
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof ProviderConnectionsSnapshotSchema.Encoded | null
    >
  }): Effect.Effect<
    void,
    typeof ProviderConnectionsUnavailableSchema.Type,
    OuterClientProviderConnections | Scope.Scope
  > =>
    Effect.gen(function* () {
      const service = yield* OuterClientProviderConnections
      const { providerId, loginId } = input.input
      if (providerId === null || loginId === null)
        return yield* publishIdleSignInWatch(input.publish, null)
      return yield* watchDeviceCodeSignIn<
        ProviderConnectionsSnapshot | null,
        typeof ProviderConnectionsUnavailableSchema.Type,
        never
      >({
        poll: service.command({
          kind: "authorization_reply",
          providerId,
          loginId,
        }),
        waiting: (value) => value?.authorization?.step.state === "authorize",
        transient: (failure) => failure.reason === "unavailable",
        pending: null,
        expiresAt: input.input.expiresAt,
        publish: input.publish,
        changes: service.signInChanges,
      })
    }),
})
