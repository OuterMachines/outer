import type { Duplex } from "node:stream"
import { pathToFileURL } from "node:url"
import { InfrastructureHostProvider } from "@outer/fleet-computer-provider"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type CredentialProviderOAuthCredentials,
  type CredentialProviderOAuthLoginCallbacks,
  type CredentialProviderOAuthLoginInput,
  RuntimeCredentialProviderRegistryService,
} from "@outer/services/provider-auth"
import {
  PrivateNetworkError,
  PrivateNetworkModuleSchema,
  type PrivateNetworkConnection,
} from "@outer/services/private-network"
import {
  NetworkOptionError,
  NetworkOptionModuleSchema,
  type NetworkOptionSession,
} from "@outer/services/network-option"
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
  Scope,
  Stream,
  type Types,
} from "effect"
import * as BunCryptoServices from "#outer/crypto/platform/bun-crypto"
import * as BunPlatformServices from "#outer/crypto/platform/bun-services"
import {
  type PluginHostAdapter,
  type PluginHostError,
  pluginHostError,
} from "#outer/runtime/services/plugin-runtime/plugin-host-protocol"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  gatewayUpdateOfWire,
  type InfrastructureHostCall,
  type InfrastructureHostSecretMaker,
  InfrastructureHostCallSchema,
  networkReadOfWire,
  networkSetupOfWire,
} from "#outer/runtime/services/plugin-runtime/infrastructure-host-wire"

export type AdapterCallContext = {
  readonly callback: (
    name: string,
    args: GatewayUnknownValue,
  ) => Promise<GatewayUnknownValue>
  readonly signal: AbortSignal
  readonly bindByteStream: (streamId: string, duplex: Duplex) => void
}

export type AdapterOutcome =
  | { readonly ok: true; readonly result: GatewayUnknownValue }
  | { readonly ok: false; readonly error: PluginHostError }

export type OpenedAdapter = {
  readonly call: (
    method: string,
    args: GatewayUnknownValue,
    context: AdapterCallContext,
  ) => Promise<AdapterOutcome>
  readonly close: () => Promise<void>
}

const services = Layer.mergeAll(
  BunPlatformServices.layer,
  BunCryptoServices.layer,
)

const decodeExports = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
)
const TaggedFailureSchema = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
})
const decodeTaggedFailure = Schema.decodeUnknownOption(TaggedFailureSchema)

function failureOutcome(cause: GatewayUnknownValue): AdapterOutcome {
  const tagged = decodeTaggedFailure(cause)
  if (tagged._tag === "None" || tagged.value._tag === "UnknownError")
    return { ok: false, error: pluginHostError(cause) }
  const message = tagged.value.message ?? messageFromUnknown(cause)
  const data = Object.fromEntries(
    [
      ["_tag", tagged.value._tag],
      ["message", message],
      ["code", tagged.value.code],
      ["reason", tagged.value.reason],
    ].filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const error: PluginHostError =
    tagged.value.code === undefined
      ? { message, data }
      : { message, code: tagged.value.code, data }
  return { ok: false, error }
}

function settle<A, E>(
  effect: Effect.Effect<A, E>,
  signal?: AbortSignal,
): Promise<AdapterOutcome> {
  return Effect.runPromiseExit(effect, { signal }).then((exit) => {
    if (Exit.isSuccess(exit)) return { ok: true, result: exit.value }
    const failure = Exit.findErrorOption(exit)
    return failureOutcome(
      failure._tag === "Some" ? failure.value : Cause.squash(exit.cause),
    )
  })
}

const importModule = (modulePath: string) =>
  import(pathToFileURL(modulePath).href).then(decodeExports)

const ProviderLayerSchema = Schema.declare<
  Layer.Layer<InfrastructureHostProvider, unknown>
>((value): value is Layer.Layer<InfrastructureHostProvider, unknown> =>
  Layer.isLayer(value),
)
const INFRASTRUCTURE_HOST_SECRET_EXPORT = "infrastructureHostSecret"
const SecretMakerSchema = Schema.declare<InfrastructureHostSecretMaker>(
  (value): value is InfrastructureHostSecretMaker =>
    Predicate.isFunction(value),
)
const RegistryLayerSchema = Schema.declare<
  Layer.Layer<RuntimeCredentialProviderRegistryService, unknown>
>(
  (
    value,
  ): value is Layer.Layer<RuntimeCredentialProviderRegistryService, unknown> =>
    Layer.isLayer(value),
)

function infrastructureCall(
  provider: Context.Service.Shape<typeof InfrastructureHostProvider>,
  call: InfrastructureHostCall,
  secret: InfrastructureHostSecretMaker,
): Promise<AdapterOutcome> {
  if (call.method === "capabilities") return settle(provider.capabilities())
  if (call.method === "connect")
    return settle(
      provider.connect === undefined
        ? Effect.void
        : provider.connect({
            credential:
              call.credential === null ? undefined : secret(call.credential),
            stateRoot: call.stateRoot,
          }),
    )
  if (call.method === "provisionHost")
    return settle(
      provider.provisionHost(
        call.spec,
        networkSetupOfWire(call.network, secret),
      ),
    )
  if (call.method === "networkStatus")
    return settle(
      provider.networkStatus(
        call.hostId,
        networkReadOfWire(call.network, secret),
      ),
    )
  if (call.method === "getHost") return settle(provider.getHost(call.hostId))
  if (call.method === "listHosts")
    return settle(
      provider.listHosts(
        call.labels === undefined ? undefined : { labels: call.labels },
      ),
    )
  if (call.method === "startHost")
    return settle(provider.startHost(call.hostId, call.requestId))
  if (call.method === "stopHost")
    return settle(provider.stopHost(call.hostId, call.requestId))
  if (call.method === "destroyHost")
    return settle(provider.destroyHost(call.hostId, call.requestId))
  if (call.method === "reimageHost")
    return settle(provider.reimageHost(call.hostId, call.patch, call.requestId))
  if (call.method === "updateHost")
    return settle(
      provider.updateHost(
        call.hostId,
        gatewayUpdateOfWire(call.update, secret),
      ),
    )
  return provider.configureWebhooks === undefined
    ? Promise.resolve(
        failureOutcome({
          _tag: "InfrastructureHostProviderError",
          code: "infrastructure_host_operation_unsupported",
          message:
            "This computer's provider cannot configure webhook exposure.",
        }),
      )
    : settle(
        provider.configureWebhooks({
          hostId: call.hostId,
          enabled: call.enabled,
          requestId: call.requestId,
        }),
      )
}

async function openInfrastructureHostProvider(
  adapter: Extract<
    PluginHostAdapter,
    { readonly kind: "infrastructure-host-provider" }
  >,
): Promise<OpenedAdapter> {
  const module = await importModule(adapter.modulePath)
  const exported = Schema.decodeUnknownSync(ProviderLayerSchema)(
    module[adapter.exportName],
  )
  const secret = Option.getOrElse(
    Schema.decodeUnknownOption(SecretMakerSchema)(
      module[INFRASTRUCTURE_HOST_SECRET_EXPORT],
    ),
    (): InfrastructureHostSecretMaker => Redacted.make,
  )
  const scope = Scope.makeUnsafe()
  const built = await Effect.runPromise(
    Layer.buildWithScope(Layer.provide(exported, services), scope),
  )
  const provider = Context.get(built, InfrastructureHostProvider)
  return {
    call: (method, args) =>
      Schema.decodeUnknownEffect(InfrastructureHostCallSchema)({
        ...(Predicate.isObject(args) ? args : {}),
        method,
      }).pipe(
        Effect.match({
          onFailure: (cause) => Promise.resolve(failureOutcome(cause)),
          onSuccess: (call) => infrastructureCall(provider, call, secret),
        }),
        Effect.runSync,
      ),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  }
}

const OAuthCredentialsSchema =
  Schema.declare<CredentialProviderOAuthCredentials>(
    (value): value is CredentialProviderOAuthCredentials =>
      Predicate.hasProperty(value, "access") &&
      Predicate.isString(value.access) &&
      Predicate.hasProperty(value, "refresh") &&
      Predicate.isString(value.refresh) &&
      Predicate.hasProperty(value, "expires") &&
      Predicate.isNumber(value.expires),
  )
const CredentialCallSchema = Schema.Struct({
  providerId: Schema.String,
  callbacks: Schema.optional(Schema.Array(Schema.String)),
  returnUrl: Schema.optional(Schema.String),
  credentials: Schema.optional(OAuthCredentialsSchema),
  secret: Schema.optional(Schema.String),
  fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  identity: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  loginHint: Schema.optional(Schema.String),
  client: Schema.optional(
    Schema.Struct({ id: Schema.String, secret: Schema.String }),
  ),
})
const FetchAnswerSchema = Schema.Struct({
  status: Schema.Number,
  statusText: Schema.String,
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  body: Schema.String,
})

function proxiedFetch(context: AdapterCallContext) {
  return async (resource: string | URL | Request, init?: RequestInit) => {
    const request = new Request(resource, init)
    const body = new Uint8Array(await request.arrayBuffer())
    const answer = Schema.decodeUnknownSync(FetchAnswerSchema)(
      await context.callback("fetch", {
        url: request.url,
        method: request.method,
        headers: [...request.headers],
        body: Buffer.from(body).toString("base64"),
      }),
    )
    return new Response(
      answer.status === 204 || answer.status === 304
        ? null
        : Buffer.from(answer.body, "base64"),
      {
        status: answer.status,
        statusText: answer.statusText,
        headers: answer.headers.map(([name, value]) => [name, value]),
      },
    )
  }
}

async function openCredentialRegistry(
  adapter: Extract<PluginHostAdapter, { readonly kind: "credential-registry" }>,
): Promise<OpenedAdapter> {
  const module = await importModule(adapter.modulePath)
  const getService = module.getService
  if (!Predicate.isFunction(getService))
    throw new Error("its module exports no getService.")
  const definition = await getService(adapter.serviceId)
  if (
    !Predicate.hasProperty(definition, "createRuntimeLayer") ||
    !Predicate.isFunction(definition.createRuntimeLayer)
  )
    throw new Error(`its service ${adapter.serviceId} has no runtime layer.`)
  const layer = Schema.decodeUnknownSync(RegistryLayerSchema)(
    definition.createRuntimeLayer(adapter.context),
  )
  const scope = Scope.makeUnsafe()
  const built = await Effect.runPromise(
    Layer.buildWithScope(Layer.provide(layer, services), scope),
  )
  const registry = Context.get(built, RuntimeCredentialProviderRegistryService)
  return {
    call: (method, args, context) => {
      const input = Schema.decodeUnknownSync(CredentialCallSchema)(args)
      const fetch = proxiedFetch(context)
      if (method === "login" && registry.loginCredentialProviderOAuth) {
        const offered = new Set(input.callbacks ?? [])
        const notify = (name: string) => (info: GatewayUnknownValue) =>
          context.callback(name, info).then(() => undefined)
        const answer = (name: string) => (prompt: GatewayUnknownValue) =>
          context.callback(name, prompt).then(String)
        const callbacks: Types.Mutable<CredentialProviderOAuthLoginCallbacks> =
          {
            signal: context.signal,
            onAuth: notify("onAuth"),
            onDeviceCode: notify("onDeviceCode"),
            onPrompt: answer("onPrompt"),
            onSelect: (prompt) =>
              context
                .callback("onSelect", prompt)
                .then((selected) =>
                  Predicate.isString(selected) ? selected : undefined,
                ),
          }
        if (offered.has("onManualCodeInput"))
          callbacks.onManualCodeInput = () => answer("onManualCodeInput")(null)
        if (offered.has("onReturn") && input.returnUrl !== undefined) {
          callbacks.returnUrl = input.returnUrl
          callbacks.onReturn = () => answer("onReturn")(null)
        }
        const login: Types.Mutable<CredentialProviderOAuthLoginInput> = {
          providerId: input.providerId,
          fetch,
          callbacks,
        }
        if (input.scopes !== undefined) login.scopes = input.scopes
        if (input.loginHint !== undefined) login.loginHint = input.loginHint
        if (input.client !== undefined) login.client = input.client
        return settle(registry.loginCredentialProviderOAuth(login))
      }
      if (
        method === "refresh" &&
        registry.refreshCredentialProviderOAuth &&
        input.credentials !== undefined
      )
        return settle(
          registry.refreshCredentialProviderOAuth({
            providerId: input.providerId,
            credentials: input.credentials,
            fetch,
            signal: context.signal,
            ...(input.client === undefined ? {} : { client: input.client }),
          }),
        )
      if (
        method === "check" &&
        registry.checkCredential &&
        input.secret !== undefined
      )
        return settle(
          registry.checkCredential({
            providerId: input.providerId,
            secret: input.secret,
            fields: input.fields ?? {},
            fetch,
            signal: context.signal,
          }),
        )
      if (
        method === "remove" &&
        registry.removeCredential &&
        input.secret !== undefined &&
        input.identity !== undefined
      )
        return settle(
          registry
            .removeCredential({
              providerId: input.providerId,
              secret: input.secret,
              identity: input.identity,
              fetch,
              signal: context.signal,
            })
            .pipe(Effect.as(null)),
        )
      return Promise.resolve({
        ok: false,
        error: {
          message: `The credential provider has no ${method} operation.`,
          code: "unsupported_operation",
          data: { unsupported: true },
        },
      })
    },
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  }
}

const NetworkCallSchema = Schema.Struct({
  connectionId: Schema.optional(Schema.String),
  placeId: Schema.optional(Schema.String),
  options: Schema.optional(Schema.JsonObject),
  credential: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  streamId: Schema.optional(Schema.String),
})

async function openPrivateNetwork(
  adapter: Extract<PluginHostAdapter, { readonly kind: "private-network" }>,
): Promise<OpenedAdapter> {
  const connector = Schema.decodeUnknownSync(PrivateNetworkModuleSchema)(
    await importModule(adapter.modulePath),
  ).privateNetworkConnector
  const connections = new Map<
    string,
    {
      readonly connection: PrivateNetworkConnection
      readonly scope: Scope.Closeable
    }
  >()
  const held = (
    connectionId: string | undefined,
  ): Effect.Effect<
    {
      readonly connection: PrivateNetworkConnection
      readonly scope: Scope.Closeable
    },
    PrivateNetworkError
  > => {
    const found =
      connectionId === undefined ? undefined : connections.get(connectionId)
    return found === undefined
      ? Effect.fail(
          new PrivateNetworkError({
            code: "disconnected",
            message: "The private network connection is closed.",
          }),
        )
      : Effect.succeed(found)
  }
  return {
    call: (method, args, context) => {
      const input = Schema.decodeUnknownSync(NetworkCallSchema)(args)
      switch (method) {
        case "open": {
          const scope = Scope.makeUnsafe()
          const credential = input.credential ?? ""
          return settle(
            connector
              .open({
                placeId: input.placeId ?? "",
                options: input.options ?? {},
                credential: { reveal: () => credential },
                spawn: (spawnArgs) =>
                  Effect.tryPromise({
                    try: () => context.callback("spawn", { args: spawnArgs }),
                    catch: (cause) =>
                      new PrivateNetworkError({
                        code: "configuration",
                        message: messageFromUnknown(cause),
                      }),
                  }).pipe(Effect.asVoid),
              })
              .pipe(
                Scope.provide(scope),
                Effect.map((connection) => {
                  const connectionId = crypto.randomUUID()
                  connections.set(connectionId, { connection, scope })
                  return { connectionId }
                }),
                Effect.onError(() => Scope.close(scope, Exit.void)),
              ),
          )
        }
        case "status":
          return settle(
            held(input.connectionId).pipe(
              Effect.flatMap(({ connection }) => connection.status),
            ),
          )
        case "watch":
          return settle(
            held(input.connectionId).pipe(
              Effect.flatMap(({ connection }) =>
                connection.changes.pipe(
                  Stream.runForEach((status) =>
                    Effect.tryPromise({
                      try: () => context.callback("status", status),
                      catch: (cause) =>
                        new PrivateNetworkError({
                          code: "transport",
                          message: messageFromUnknown(cause),
                        }),
                    }),
                  ),
                ),
              ),
              Effect.as(null),
            ),
            context.signal,
          )
        case "dial":
          return settle(
            held(input.connectionId).pipe(
              Effect.flatMap(({ connection }) =>
                connection.dial(input.hostname ?? "", input.port ?? 0),
              ),
              Effect.map((duplex) => {
                context.bindByteStream(input.streamId ?? "", duplex)
                return { streamId: input.streamId ?? "" }
              }),
            ),
          )
        case "close":
          return settle(
            held(input.connectionId).pipe(
              Effect.flatMap(({ connection, scope }) =>
                connection.close.pipe(
                  Effect.ensuring(Scope.close(scope, Exit.void)),
                  Effect.ensuring(
                    Effect.sync(() =>
                      connections.delete(input.connectionId ?? ""),
                    ),
                  ),
                ),
              ),
            ),
          )
        default:
          return Promise.resolve(
            failureOutcome(
              new Error(`The private network connector has no ${method}.`),
            ),
          )
      }
    },
    close: () =>
      Effect.runPromise(
        Effect.forEach(
          [...connections.values()],
          ({ connection, scope }) =>
            connection.close.pipe(
              Effect.ignore,
              Effect.ensuring(Scope.close(scope, Exit.void)),
            ),
          { discard: true },
        ),
      ),
  }
}

const NetworkOptionCallSchema = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
  ports: Schema.optional(
    Schema.Array(
      Schema.Struct({
        port: Schema.Int,
        tls: Schema.Boolean,
        target: Schema.Int,
      }),
    ),
  ),
  forwards: Schema.optional(
    Schema.Array(
      Schema.Struct({
        host: Schema.String,
        port: Schema.Int,
        target: Schema.Int,
      }),
    ),
  ),
  settings: Schema.optional(Schema.JsonObject),
  computer: Schema.optional(
    Schema.Struct({ computerId: Schema.String, displayName: Schema.String }),
  ),
  gateway: Schema.optional(
    Schema.Struct({
      mainHost: Schema.String,
      mainPort: Schema.Number,
      tlsPort: Schema.NullOr(Schema.Number),
    }),
  ),
  forward: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ socket: Schema.String, token: Schema.String }),
    ),
  ),
  credential: Schema.optional(Schema.NullOr(Schema.String)),
  directory: Schema.optional(Schema.String),
  deviceIdentityLocation: Schema.optional(Schema.String),
})
const SecretReadAnswerSchema = Schema.Struct({
  value: Schema.NullOr(Schema.String),
})

type HeldNetworkOption = {
  session: NetworkOptionSession | undefined
  readonly scope: Scope.Closeable
  readonly calls: Array<AdapterCallContext>
}

function networkOptionCallback(
  held: HeldNetworkOption,
  name:
    | "spawn"
    | "secretRead"
    | "secretWrite"
    | "deviceIdentityRead"
    | "deviceIdentityWrite",
  args: GatewayUnknownValue,
) {
  return Effect.tryPromise({
    try: () => {
      const context = held.calls.at(-1)
      if (context === undefined)
        throw new Error(
          "A network option reaches its helper and its secret only while Outer is asking it something: from open, status, act or close.",
        )
      return context.callback(name, args)
    },
    catch: (cause) =>
      new NetworkOptionError({
        code: name === "spawn" ? "helper" : "secret",
        message: messageFromUnknown(cause),
      }),
  })
}

function heldValueRead(
  held: HeldNetworkOption,
  name: "secretRead" | "deviceIdentityRead",
) {
  return networkOptionCallback(held, name, {}).pipe(
    Effect.flatMap((answer) =>
      Schema.decodeUnknownEffect(SecretReadAnswerSchema)(answer).pipe(
        Effect.mapError(
          () =>
            new NetworkOptionError({
              code: "secret",
              message:
                "Outer answered the secret read with a value the option cannot read.",
            }),
        ),
      ),
    ),
    Effect.map((answer) => Option.fromNullishOr(answer.value)),
  )
}

function duringCall<A, E>(
  held: HeldNetworkOption,
  context: AdapterCallContext,
  effect: Effect.Effect<A, E>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => held.calls.push(context)),
    () => effect,
    () =>
      Effect.sync(() => {
        const at = held.calls.lastIndexOf(context)
        if (at >= 0) held.calls.splice(at, 1)
      }),
  )
}

async function openNetworkOption(
  adapter: Extract<PluginHostAdapter, { readonly kind: "network-option" }>,
): Promise<OpenedAdapter> {
  const option = Schema.decodeUnknownSync(NetworkOptionModuleSchema)(
    await importModule(adapter.modulePath),
  ).networkOption
  const sessions = new Map<string, HeldNetworkOption>()
  const held = (
    sessionId: string | undefined,
  ): Effect.Effect<
    HeldNetworkOption & { readonly session: NetworkOptionSession },
    NetworkOptionError
  > => {
    const found = sessionId === undefined ? undefined : sessions.get(sessionId)
    const session = found?.session
    return found === undefined || session === undefined
      ? Effect.fail(
          new NetworkOptionError({
            code: "transport",
            message: "The network option's session is closed.",
          }),
        )
      : Effect.succeed({ ...found, session })
  }
  const closeHeld = (sessionId: string, entry: HeldNetworkOption) =>
    (entry.session === undefined ? Effect.void : entry.session.close).pipe(
      Effect.ensuring(Scope.close(entry.scope, Exit.void)),
      Effect.ensuring(Effect.sync(() => sessions.delete(sessionId))),
    )
  return {
    call: (method, args, context) => {
      const input = Schema.decodeUnknownSync(NetworkOptionCallSchema)(args)
      switch (method) {
        case "open": {
          const sessionId = crypto.randomUUID()
          const entry: HeldNetworkOption = {
            session: undefined,
            scope: Scope.makeUnsafe(),
            calls: [],
          }
          sessions.set(sessionId, entry)
          const credential = input.credential ?? null
          const forward = input.forward ?? null
          return settle(
            duringCall(
              entry,
              context,
              option
                .open({
                  computer: input.computer ?? {
                    computerId: "",
                    displayName: "",
                  },
                  settings: input.settings ?? {},
                  gateway: input.gateway ?? {
                    mainHost: "127.0.0.1",
                    mainPort: 0,
                    tlsPort: null,
                  },
                  forward: forward ?? undefined,
                  credential:
                    credential === null
                      ? undefined
                      : { reveal: () => credential },
                  directory: input.directory ?? "",
                  secret: {
                    read: heldValueRead(entry, "secretRead"),
                    write: (value) =>
                      networkOptionCallback(entry, "secretWrite", {
                        value,
                      }).pipe(Effect.asVoid),
                  },
                  deviceIdentity: {
                    location: input.deviceIdentityLocation ?? "",
                    read: heldValueRead(entry, "deviceIdentityRead"),
                    write: (value) =>
                      networkOptionCallback(entry, "deviceIdentityWrite", {
                        value,
                      }).pipe(Effect.asVoid),
                  },
                  spawn: (spawnArgs) =>
                    networkOptionCallback(entry, "spawn", {
                      args: spawnArgs,
                    }).pipe(Effect.asVoid),
                })
                .pipe(
                  Scope.provide(entry.scope),
                  Effect.map((session) => {
                    entry.session = session
                    return { sessionId }
                  }),
                  Effect.onError(() =>
                    closeHeld(sessionId, entry).pipe(Effect.ignore),
                  ),
                ),
            ),
          )
        }
        case "status":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) =>
                duringCall(entry, context, entry.session.status),
              ),
            ),
          )
        case "act":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) =>
                duringCall(
                  entry,
                  context,
                  entry.session.act(input.action ?? ""),
                ),
              ),
            ),
          )
        case "settings":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) => {
                const apply = entry.session.applySettings
                return apply === undefined
                  ? Effect.succeed("reopen" as const)
                  : duringCall(entry, context, apply(input.settings ?? {}))
              }),
              Effect.map((outcome) => ({ outcome })),
            ),
          )
        case "ports":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) => {
                const serve = entry.session.servePorts
                const asked = input.ports ?? []
                return serve === undefined
                  ? Effect.succeed(
                      asked.map((port) => ({
                        port: port.port,
                        served: false,
                        reason:
                          "This network option does not serve a Task's ports.",
                      })),
                    )
                  : duringCall(entry, context, serve(asked))
              }),
              Effect.map((ports) => ({ ports })),
            ),
          )
        case "forwards":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) => {
                const forward = entry.session.forwardPorts
                const asked = input.forwards ?? []
                return forward === undefined
                  ? Effect.succeed(
                      asked.map((port) => ({
                        host: port.host,
                        port: port.port,
                        listening: false,
                        reason:
                          "This network option does not listen on its addresses for Outer.",
                      })),
                    )
                  : duringCall(entry, context, forward(asked))
              }),
              Effect.map((forwards) => ({ forwards })),
            ),
          )
        case "close":
          return settle(
            held(input.sessionId).pipe(
              Effect.flatMap((entry) =>
                duringCall(
                  entry,
                  context,
                  closeHeld(input.sessionId ?? "", entry),
                ),
              ),
            ),
          )
        default:
          return Promise.resolve(
            failureOutcome(new Error(`The network option has no ${method}.`)),
          )
      }
    },
    close: () =>
      Effect.runPromise(
        Effect.forEach(
          [...sessions.entries()],
          ([sessionId, entry]) =>
            closeHeld(sessionId, entry).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
  }
}

export function openHostAdapter(
  adapter: PluginHostAdapter,
): Promise<OpenedAdapter> {
  if (adapter.kind === "infrastructure-host-provider")
    return openInfrastructureHostProvider(adapter)
  if (adapter.kind === "credential-registry")
    return openCredentialRegistry(adapter)
  if (adapter.kind === "network-option") return openNetworkOption(adapter)
  if (adapter.kind === "place-driver")
    return import("#outer/runtime/services/plugin-runtime/place-driver-adapter").then(
      (module) => module.openPlaceDriver(adapter),
    )
  return openPrivateNetwork(adapter)
}
