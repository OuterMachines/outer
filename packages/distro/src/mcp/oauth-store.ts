import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import {
  OAuthClientInformationFullSchema,
  OAuthClientInformationSchema,
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  OAuthTokensSchema,
  OpenIdProviderDiscoveryMetadataSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { Effect, Option, Redacted, Schema, SchemaIssue } from "effect"
import type {
  SpaceSecretRefused,
  SpaceSecretsApi,
} from "#outer/credentials/space-secrets"
import { normalizeMcpServerId } from "#outer/mcp/secret-refs"
import * as Crypto from "@outer/utils/crypto"

const PENDING_OAUTH_MAX_AGE_MS = 10 * 60 * 1000

const OAuthClientInformationMixedValueSchema =
  Schema.declareConstructor<OAuthClientInformationMixed>()(
    [],
    () => (value, ast, options) => {
      const fullClientInformation =
        OAuthClientInformationFullSchema.safeParse(value)
      if (fullClientInformation.success) {
        return Effect.succeed(fullClientInformation.data)
      }
      const clientInformation = OAuthClientInformationSchema.safeParse(value)
      return clientInformation.success
        ? Effect.succeed(clientInformation.data)
        : Effect.fail(new SchemaIssue.InvalidType(ast, value, options))
    },
  )
const OAuthTokensValueSchema = Schema.declareConstructor<OAuthTokens>()(
  [],
  () => (value, ast, options) => {
    const tokens = OAuthTokensSchema.safeParse(value)
    return tokens.success
      ? Effect.succeed(tokens.data)
      : Effect.fail(new SchemaIssue.InvalidType(ast, value, options))
  },
)
const OAuthDiscoveryStateContractSchema = Schema.Struct({
  authorizationServerUrl: Schema.String,
  authorizationServerMetadata: Schema.optional(Schema.Json),
  resourceMetadata: Schema.optional(Schema.Json),
  resourceMetadataUrl: Schema.optional(Schema.String),
})
const decodeOAuthDiscoveryStateContract = Schema.decodeUnknownOption(
  OAuthDiscoveryStateContractSchema,
)
const OAuthDiscoveryStateValueSchema =
  Schema.declareConstructor<OAuthDiscoveryState>()(
    [],
    () => (value, ast, options) => {
      const invalidType = () =>
        Effect.fail(new SchemaIssue.InvalidType(ast, value, options))
      const decoded = Option.getOrUndefined(
        decodeOAuthDiscoveryStateContract(value),
      )
      if (!decoded) return invalidType()

      let authorizationServerMetadata
      if (decoded.authorizationServerMetadata !== undefined) {
        const openIdMetadata = OpenIdProviderDiscoveryMetadataSchema.safeParse(
          decoded.authorizationServerMetadata,
        )
        if (openIdMetadata.success) {
          authorizationServerMetadata = openIdMetadata.data
        } else {
          const oauthMetadata = OAuthMetadataSchema.safeParse(
            decoded.authorizationServerMetadata,
          )
          if (!oauthMetadata.success) return invalidType()
          authorizationServerMetadata = oauthMetadata.data
        }
      }

      let resourceMetadata
      if (decoded.resourceMetadata !== undefined) {
        const parsedResourceMetadata =
          OAuthProtectedResourceMetadataSchema.safeParse(
            decoded.resourceMetadata,
          )
        if (!parsedResourceMetadata.success) return invalidType()
        resourceMetadata = parsedResourceMetadata.data
      }

      const discoveryState: OAuthDiscoveryState = {
        authorizationServerUrl: decoded.authorizationServerUrl,
      }
      if (authorizationServerMetadata !== undefined) {
        discoveryState.authorizationServerMetadata = authorizationServerMetadata
      }
      if (resourceMetadata !== undefined) {
        discoveryState.resourceMetadata = resourceMetadata
      }
      if (decoded.resourceMetadataUrl !== undefined) {
        discoveryState.resourceMetadataUrl = decoded.resourceMetadataUrl
      }
      return Effect.succeed(discoveryState)
    },
  )
const decodeOAuthClientInformationOption = Schema.decodeUnknownOption(
  OAuthClientInformationMixedValueSchema,
)
const decodeOAuthTokensOption = Schema.decodeUnknownOption(
  OAuthTokensValueSchema,
)
const decodeOAuthDiscoveryStateOption = Schema.decodeUnknownOption(
  OAuthDiscoveryStateValueSchema,
)

const StoredMcpOAuthSessionSchema = Schema.Struct({
  serverUrl: Schema.String,
  redirectUrl: Schema.String,
  authorizationUrl: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  codeVerifier: Schema.optional(Schema.String),
  clientInformation: Schema.optional(OAuthClientInformationMixedValueSchema),
  tokens: Schema.optional(OAuthTokensValueSchema),
  discoveryState: Schema.optional(OAuthDiscoveryStateValueSchema),
  updatedAt: Schema.Trim.check(Schema.isMinLength(1)),
})

const decodeStoredMcpOAuthSessionJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredMcpOAuthSessionSchema),
)

type StoredMcpOAuthSession = Schema.Schema.Type<
  typeof StoredMcpOAuthSessionSchema
>

export type McpOAuthSessions = {
  readonly read: (input: {
    readonly spaceId: string
    readonly serverId: string
  }) => Effect.Effect<StoredMcpOAuthSession | null, Error>
  readonly write: (input: {
    readonly spaceId: string
    readonly serverId: string
    readonly session: StoredMcpOAuthSession
  }) => Effect.Effect<void, Error>
  readonly remove: (input: {
    readonly spaceId: string
    readonly serverId: string
  }) => Effect.Effect<void, Error>
}

const MCP_OAUTH_SECRET_PREFIX = "mcp-oauth."

function mcpOAuthSecretName(serverId: string) {
  return Schema.decodeUnknownSync(SecretNameSchema)(
    `${MCP_OAUTH_SECRET_PREFIX}${normalizeMcpServerId(serverId)}`,
  )
}

function custodyFailure(cause: SpaceSecretRefused) {
  return new Error(cause.message)
}

export function custodyMcpOAuthSessions(
  secrets: SpaceSecretsApi,
): McpOAuthSessions {
  return {
    read: (input) =>
      secrets
        .use({
          spaceId: input.spaceId,
          name: mcpOAuthSecretName(input.serverId),
          use: (secret) => Effect.succeed(Redacted.value(secret)),
        })
        .pipe(
          Effect.map(decodeStoredMcpOAuthSessionJson),
          Effect.catchTag("SpaceSecretRefused", (cause) =>
            cause.code === "not_found"
              ? Effect.succeed(null)
              : Effect.fail(custodyFailure(cause)),
          ),
        ),
    write: (input) =>
      secrets
        .hold({
          spaceId: input.spaceId,
          name: mcpOAuthSecretName(input.serverId),
          value: Redacted.make(JSON.stringify(input.session)),
        })
        .pipe(Effect.mapError(custodyFailure)),
    remove: (input) =>
      secrets
        .release({
          spaceId: input.spaceId,
          name: mcpOAuthSecretName(input.serverId),
        })
        .pipe(
          Effect.catchTag("SpaceSecretRefused", (cause) =>
            cause.code === "not_found"
              ? Effect.void
              : Effect.fail(custodyFailure(cause)),
          ),
        ),
  }
}

export function releaseMcpOAuthSessions(input: {
  readonly secrets: SpaceSecretsApi
  readonly spaceId: string
}) {
  return input.secrets.names(input.spaceId).pipe(
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => name.startsWith(MCP_OAUTH_SECRET_PREFIX)),
        (name) => input.secrets.release({ spaceId: input.spaceId, name }),
        { discard: true },
      ),
    ),
  )
}

function loopbackHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  )
}

function requireSecureEndpoint(name: string, value: string | URL) {
  const url = new URL(value)
  if (url.protocol !== "https:" && !loopbackHost(url.hostname))
    throw new Error(
      `The MCP server's ${name} ${url.href} is not https, so Outer will not send credentials to it.`,
    )
}

function requireSafeMcpAuthorizationServer(state: OAuthDiscoveryState) {
  const metadata = state.authorizationServerMetadata
  if (metadata === undefined) {
    requireSecureEndpoint("authorization server", state.authorizationServerUrl)
    return
  }
  if (!(metadata.code_challenge_methods_supported ?? []).includes("S256"))
    throw new Error(
      "The MCP server's sign-in does not offer PKCE with S256, so Outer will not sign in to it.",
    )
  requireSecureEndpoint("token endpoint", metadata.token_endpoint)
  if (metadata.authorization_endpoint !== undefined) {
    requireSecureEndpoint(
      "authorization endpoint",
      metadata.authorization_endpoint,
    )
  }
}

function requireMcpAuthorizationIssuer(input: {
  readonly state: OAuthDiscoveryState | undefined
  readonly iss: string | undefined
}) {
  const metadata = input.state?.authorizationServerMetadata
  if (metadata === undefined) return
  const promised =
    "authorization_response_iss_parameter_supported" in metadata &&
    metadata.authorization_response_iss_parameter_supported === true
  if ((promised || input.iss !== undefined) && input.iss !== metadata.issuer)
    throw new Error(
      `The sign-in answer came from ${input.iss ?? "an unnamed server"}, not ${metadata.issuer}.`,
    )
}

function boundToAuthorizationServer<
  Credential extends { readonly issuer?: string | undefined },
>(credential: Credential | undefined) {
  return credential?.issuer === undefined ? undefined : credential
}

function mcpStepUpScope(
  granted: string | undefined,
  challenged: string | undefined,
) {
  const scopes = [
    ...new Set(
      [granted ?? "", challenged ?? ""]
        .join(" ")
        .split(/\s+/)
        .filter((scope) => scope.length > 0),
    ),
  ]
  return scopes.length === 0 ? undefined : scopes.join(" ")
}

function pendingAuthorizationIsFresh(session: StoredMcpOAuthSession): boolean {
  if (!session.state || session.tokens) return false
  const updatedAt = Date.parse(session.updatedAt)
  return Number.isFinite(updatedAt)
    ? Date.now() - updatedAt < PENDING_OAUTH_MAX_AGE_MS
    : false
}

function decodeStoredMcpOAuthSessionJson(raw: string) {
  const decoded = Option.getOrUndefined(
    decodeStoredMcpOAuthSessionJsonOption(raw),
  )
  return decoded ?? null
}

type McpOAuthSessionPlace = {
  readonly sessions: McpOAuthSessions
  readonly spaceId: string
  readonly serverId: string
}

function patchMcpOAuthSession(
  input: McpOAuthSessionPlace & {
    readonly patch: Partial<StoredMcpOAuthSession>
  },
) {
  return Effect.gen(function* () {
    const current = yield* input.sessions.read(input)
    const serverUrl = input.patch.serverUrl ?? current?.serverUrl
    const redirectUrl = input.patch.redirectUrl ?? current?.redirectUrl
    if (!serverUrl || !redirectUrl) return
    yield* input.sessions.write({
      spaceId: input.spaceId,
      serverId: input.serverId,
      session: {
        ...current,
        ...input.patch,
        serverUrl,
        redirectUrl,
        updatedAt: new Date().toISOString(),
      },
    })
  })
}

export class OuterMcpOAuthClientProvider implements OAuthClientProvider {
  readonly #place: McpOAuthSessionPlace
  readonly #serverName: string
  readonly #serverUrl: string
  readonly #redirectUrl: string
  readonly #crypto: Crypto.Crypto
  readonly #presetClient: McpOAuthPresetClient | undefined
  #reusingPendingAuthorization = false

  constructor(input: {
    readonly sessions: McpOAuthSessions
    readonly spaceId: string
    readonly serverId: string
    readonly serverName: string
    readonly serverUrl: string
    readonly redirectUrl: string
    readonly crypto: Crypto.Crypto
    readonly presetClient?: McpOAuthPresetClient
  }) {
    this.#place = {
      sessions: input.sessions,
      spaceId: input.spaceId,
      serverId: normalizeMcpServerId(input.serverId),
    }
    this.#serverName = input.serverName
    this.#serverUrl = input.serverUrl
    this.#redirectUrl = input.redirectUrl
    this.#crypto = input.crypto
    this.#presetClient = input.presetClient
  }

  #run<A>(effect: Effect.Effect<A, Error, Crypto.Crypto>): Promise<A> {
    return Effect.runPromise(
      effect.pipe(Effect.provideService(Crypto.Crypto, this.#crypto)),
    )
  }

  #session() {
    return this.#run(this.#place.sessions.read(this.#place))
  }

  #patch(patch: Partial<StoredMcpOAuthSession>) {
    return this.#run(
      patchMcpOAuthSession({
        ...this.#place,
        patch: {
          serverUrl: this.#serverUrl,
          redirectUrl: this.#redirectUrl,
          ...patch,
        },
      }),
    )
  }

  get redirectUrl(): string {
    return this.#redirectUrl
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Outer",
      redirect_uris: [this.#redirectUrl],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }
  }

  async state(): Promise<string> {
    const session = await this.#session()
    if (session && pendingAuthorizationIsFresh(session)) {
      this.#reusingPendingAuthorization = true
      return session.state ?? ""
    }
    const state = await this.#run(
      Effect.flatMap(Crypto.Crypto, (crypto) => crypto.randomUUIDv4),
    )
    await this.#patch({ state })
    this.#reusingPendingAuthorization = false
    return state
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const session = await this.#session()
    const stored = Option.getOrUndefined(
      decodeOAuthClientInformationOption(session?.clientInformation),
    )
    const preset = this.#presetClient
    if (preset === undefined) {
      const bound = boundToAuthorizationServer(stored)
      if (bound !== undefined) return bound
      return stored !== undefined &&
        session !== null &&
        pendingAuthorizationIsFresh(session)
        ? stored
        : undefined
    }
    if (stored?.client_id === preset.clientId) return stored
    const clientInformation: OAuthClientInformationMixed =
      preset.clientSecret === undefined
        ? { client_id: preset.clientId }
        : { client_id: preset.clientId, client_secret: preset.clientSecret }
    await this.#patch({ clientInformation, tokens: undefined })
    return clientInformation
  }

  async saveClientInformation(
    clientInformation: OAuthClientInformationMixed,
  ): Promise<void> {
    const preset = this.#presetClient
    if (preset !== undefined && clientInformation.client_id !== preset.clientId)
      throw new Error(
        `The MCP server "${this.#serverName}" now signs in at ${clientInformation.issuer ?? "another authorization server"}, not where its configured OAuth client was first used, so Outer will not sign in to it.`,
      )
    await this.#patch({ clientInformation })
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return boundToAuthorizationServer(
      Option.getOrUndefined(
        decodeOAuthTokensOption((await this.#session())?.tokens),
      ),
    )
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.#patch({
      tokens,
      state: undefined,
      authorizationUrl: undefined,
      codeVerifier: undefined,
    })
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    requireSecureEndpoint("authorization URL", authorizationUrl)
    if (this.#reusingPendingAuthorization) return
    await this.#patch({ authorizationUrl: authorizationUrl.toString() })
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    if (this.#reusingPendingAuthorization) return
    await this.#patch({ codeVerifier })
  }

  async codeVerifier(): Promise<string> {
    const verifier = (await this.#session())?.codeVerifier
    if (!verifier) {
      throw new Error(
        `Missing OAuth verifier for MCP server "${this.#serverName}".`,
      )
    }
    return verifier
  }

  async prepareStepUp(challenged: string | undefined) {
    const granted = (await this.tokens())?.scope
    await this.#patch({
      tokens: undefined,
      state: undefined,
      authorizationUrl: undefined,
      codeVerifier: undefined,
    })
    return mcpStepUpScope(granted, challenged)
  }

  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ): Promise<void> {
    if (scope === "all") {
      await this.#run(this.#place.sessions.remove(this.#place))
      return
    }
    await this.#patch(
      scope === "client"
        ? { clientInformation: undefined }
        : scope === "tokens"
          ? { tokens: undefined }
          : scope === "verifier"
            ? { codeVerifier: undefined }
            : { discoveryState: undefined },
    )
  }

  async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
    requireSafeMcpAuthorizationServer(state)
    await this.#patch({ discoveryState: state })
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return Option.getOrUndefined(
      decodeOAuthDiscoveryStateOption((await this.#session())?.discoveryState),
    )
  }
}

function mcpOAuthCallbackPath(input: {
  readonly personId: string
  readonly serverId: string
  readonly spaceId: string
}): string {
  return `/gateway/v1/mcp-oauth/callback/${encodeURIComponent(
    input.personId,
  )}/${encodeURIComponent(normalizeMcpServerId(input.serverId))}/${encodeURIComponent(input.spaceId)}`
}

function mcpOAuthRedirectUrl(input: {
  readonly baseUrl: string
  readonly personId: string
  readonly serverId: string
  readonly spaceId: string
}): string {
  return new URL(mcpOAuthCallbackPath(input), input.baseUrl).toString()
}

type McpOAuthPresetClient = {
  readonly clientId: string
  readonly clientSecret?: string | undefined
}

export function createMcpOAuthClientProvider(input: {
  readonly sessions: McpOAuthSessions
  readonly spaceId: string
  readonly personId: string
  readonly serverId: string
  readonly serverName: string
  readonly serverUrl: string
  readonly redirectBaseUrl: string
  readonly presetClient?: McpOAuthPresetClient
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    return new OuterMcpOAuthClientProvider({
      sessions: input.sessions,
      spaceId: input.spaceId,
      serverId: input.serverId,
      serverName: input.serverName,
      serverUrl: input.serverUrl,
      redirectUrl: mcpOAuthRedirectUrl({
        baseUrl: input.redirectBaseUrl,
        personId: input.personId,
        serverId: input.serverId,
        spaceId: input.spaceId,
      }),
      crypto,
      ...(input.presetClient === undefined
        ? {}
        : { presetClient: input.presetClient }),
    })
  })
}

export function finishMcpOAuthCallback(input: {
  readonly sessions: McpOAuthSessions
  readonly spaceId: string
  readonly serverId: string
  readonly state: string
  readonly authorizationCode: string
  readonly iss: string | undefined
  readonly fetch?: FetchLike | undefined
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const session = yield* input.sessions.read(input)
    if (!session) {
      return yield* Effect.fail(new Error("OAuth session was not found."))
    }
    if (
      !session.state ||
      session.state !== input.state ||
      !pendingAuthorizationIsFresh(session)
    ) {
      return yield* Effect.fail(
        new Error("OAuth state did not match or has expired."),
      )
    }
    yield* Effect.try({
      try: () =>
        requireMcpAuthorizationIssuer({
          state: Option.getOrUndefined(
            decodeOAuthDiscoveryStateOption(session.discoveryState),
          ),
          iss: input.iss,
        }),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
    const provider = new OuterMcpOAuthClientProvider({
      sessions: input.sessions,
      spaceId: input.spaceId,
      serverId: input.serverId,
      serverName: input.serverId,
      serverUrl: session.serverUrl,
      redirectUrl: session.redirectUrl,
      crypto,
    })
    return yield* Effect.tryPromise({
      try: () =>
        auth(provider, {
          serverUrl: session.serverUrl,
          authorizationCode: input.authorizationCode,
          ...(input.fetch === undefined ? {} : { fetchFn: input.fetch }),
        }),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
  })
}
