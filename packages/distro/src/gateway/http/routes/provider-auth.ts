import { UsersAuthService } from "@outer/gate"
import {
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
  GatewayProviderAuthApiKeyInputSchema,
  GatewayProviderAuthOAuthCallbackInputSchema,
  GatewayProviderAuthOAuthCancelInputSchema,
} from "@outer/gate/contracts/users-auth"
import { Effect, Option, Result, Schema } from "effect"
import { resolveActiveDistributionProviderAuthDefinition } from "#outer/users/services/provider-auth-catalog"
import type { UserPluginAccountsChangeResult } from "@outer/gate/contracts/user-plugins"
import {
  answerModelSignIn,
  startModelSignIn,
} from "#outer/plugins/model-logins"
import {
  modelAccountsChanged,
  modelAccountVersions,
} from "#outer/users/model-accounts-changed"
import {
  deleteProviderAuth,
  InvalidProviderTokenError,
  listPersonProviderAuth,
  ProviderAccountUnavailableError,
  PROVIDER_TOKEN_METHOD_UNAVAILABLE,
  ProviderTokenMethodUnavailableError,
  updateProviderAuth,
} from "#outer/users/services/users-auth-service"
import { stringField } from "#outer/gateway/http/fields"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { badRequest, ok, readJsonBody } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"

const CallbackRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeCallbackRecord = Schema.decodeUnknownOption(CallbackRecordSchema)
const isProviderAuthToken = Schema.is(ProviderAuthTokenSchema)

type ProviderAuthAction =
  | "api-key"
  | "token"
  | "disconnect"
  | "oauth/authorize"
  | "oauth/callback"
  | "oauth/cancel"

function listProviderAuth(input: GatewayRouteInput): GatewayRouteResult {
  return Effect.gen(function* () {
    return ok(input.request, input.options, yield* listPersonProviderAuth())
  })
}

function providerAuthRoute(
  input: GatewayRouteInput,
  action: ProviderAuthAction,
  paired: boolean,
): GatewayRouteResult {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const providerId = routeParameter(input, "providerId")
    const personId = yield* auth.currentPersonId()
    const provider = yield* resolveActiveDistributionProviderAuthDefinition(
      providerId,
      {
        personId,
      },
    )
    if (!provider) {
      return badRequest(request, options, `Unknown provider "${providerId}".`)
    }

    if (action === "api-key") {
      const body = yield* decodeRequest(GatewayProviderAuthApiKeyInputSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(request))
      return ok(
        request,
        options,
        yield* updateProviderAuth({
          providerId,
          apiKey: stringField(body, "apiKey"),
          credentialType: "api_key",
        }),
      )
    }

    if (action === "token") {
      if (!provider.methods?.some((method) => method.type === "token"))
        return badRequest(request, options, PROVIDER_TOKEN_METHOD_UNAVAILABLE)
      const token = normalizeProviderAuthToken(
        stringField(yield* readJsonBody(request), "token"),
      )
      if (!isProviderAuthToken(token)) {
        return badRequest(
          request,
          options,
          "That does not look like a valid token. Copy the whole token and try again.",
        )
      }
      return yield* updateProviderAuth({
        providerId,
        credentialType: "token",
        token,
      }).pipe(
        Effect.map((result) => ok(request, options, result)),
        Effect.catch((error) =>
          error instanceof InvalidProviderTokenError ||
          error instanceof ProviderTokenMethodUnavailableError
            ? Effect.succeed(badRequest(request, options, error.message))
            : Effect.fail(error),
        ),
      )
    }

    if (action === "disconnect") {
      const connectionId = url.searchParams.get("connectionId")
      if (connectionId !== null)
        return yield* updateProviderAuth({
          providerId,
          operation: "delete_connection",
          connectionId,
        }).pipe(
          Effect.map((result) => ok(request, options, result)),
          Effect.catch((error) =>
            error instanceof ProviderAccountUnavailableError
              ? Effect.succeed(badRequest(request, options, error.message))
              : Effect.fail(error),
          ),
        )
      return ok(request, options, yield* deleteProviderAuth(providerId))
    }

    if (action === "oauth/authorize")
      return yield* signedIn(
        startModelSignIn({ personId, providerId }),
        input,
        personId,
      )

    if (action === "oauth/cancel") {
      const record = yield* decodeRequest(
        GatewayProviderAuthOAuthCancelInputSchema,
        {
          onExcessProperty: "error",
        },
      )(yield* readJsonBody(request))
      const loginId = stringField(record, "loginId")
      if (!loginId)
        return badRequest(request, options, "A sign-in to cancel is required.")
      yield* answerModelSignIn({
        personId,
        providerId,
        loginId,
        cancel: true,
      }).pipe(Effect.ignore)
      return ok(request, options, { providerId })
    }

    const body = yield* readJsonBody(request)
    const record = paired
      ? yield* decodeRequest(GatewayProviderAuthOAuthCallbackInputSchema, {
          onExcessProperty: "error",
        })(body)
      : Option.getOrElse(decodeCallbackRecord(body), () => ({}))
    const loginId = stringField(record, "loginId")
    const answer = Object.hasOwn(record, "value")
      ? answerModelSignIn({
          personId,
          providerId,
          loginId,
          value: stringField(record, "value"),
          cancel: false,
        })
      : answerModelSignIn({ personId, providerId, loginId, cancel: false })
    return yield* signedIn(answer, input, personId)
  })
}

function signedIn<E extends { readonly message: string }, R>(
  change: Effect.Effect<UserPluginAccountsChangeResult["signIn"], E, R>,
  input: GatewayRouteInput,
  personId: string,
) {
  return Effect.gen(function* () {
    const before = yield* modelAccountVersions(personId)
    const result = yield* change.pipe(Effect.result)
    if (Result.isFailure(result))
      return badRequest(input.request, input.options, result.failure.message)
    yield* modelAccountsChanged({
      personId,
      before,
      reason: "provider_auth:sign_in",
    })
    return ok(input.request, input.options, {
      step: result.success?.step ?? {
        state: "error" as const,
        message: "The sign-in has ended. Start it again.",
      },
    })
  })
}

export const providerAuthOperations = {
  "users.me.auth.providers.list": listProviderAuth,
  "users.me.auth.providers.apiKey.set": (input) =>
    providerAuthRoute(input, "api-key", false),
  "users.me.auth.providers.token.set": (input) =>
    providerAuthRoute(input, "token", false),
  "users.me.auth.providers.clear": (input) =>
    providerAuthRoute(input, "disconnect", false),
  "users.me.auth.providers.oauth.authorize": (input) =>
    providerAuthRoute(input, "oauth/authorize", false),
  "users.me.auth.providers.oauth.callback": (input) =>
    providerAuthRoute(input, "oauth/callback", false),
  "users.me.auth.providers.oauth.cancel": (input) =>
    providerAuthRoute(input, "oauth/cancel", false),
  "apps.providers.list": listProviderAuth,
  "apps.providers.connectApiKey": (input) =>
    providerAuthRoute(input, "api-key", true),
  "apps.providers.connectToken": (input) =>
    providerAuthRoute(input, "token", true),
  "apps.providers.disconnect": (input) =>
    providerAuthRoute(input, "disconnect", true),
  "apps.providers.authorize": (input) =>
    providerAuthRoute(input, "oauth/authorize", true),
  "apps.providers.reply": (input) =>
    providerAuthRoute(input, "oauth/callback", true),
  "apps.providers.cancel": (input) =>
    providerAuthRoute(input, "oauth/cancel", true),
} satisfies GatewayOperationHandlers
