import { managedSelfSignupDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  acceptFirstAccountSetupCode,
  FIRST_ACCOUNT_SETUP_CODE_HEADER,
  retireFirstAccountSetupCode,
} from "#outer/gateway/http/first-account-setup-code"
import {
  AuthBootstrapAdminInputSchema,
  AuthLoginInputSchema,
  AuthLogoutInputSchema,
  AuthSignupInputSchema,
  getBearerToken,
  SelfSignupUpdateInputSchema,
  UsersAuthService,
} from "@outer/gate"
import { Effect, Option } from "effect"
import { OuterUsersRepository } from "#outer/users/repository"
import { createAccountInvite } from "#outer/users/account-invites"
import {
  AuthRefused,
  bootstrapAdmin,
  signUpUser,
} from "#outer/users/services/users-auth-service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  PasswordOnOtherComputers,
  passwordOnOtherComputers,
} from "#outer/fleet/password-on-other-computers"
import { AccountInviteCreateInputSchema } from "@outer/gate/contracts/account-invite"
import {
  forbidden,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { isPersonPrincipal } from "#outer/gateway/http/routes/authorization"
import {
  localTokenAuthError,
  localTokenOriginError,
} from "#outer/gateway/http/routes/core"

function requireAdmin(context: GatewayRouteContext, action: string) {
  return Effect.gen(function* () {
    if (!context.auth) {
      return unauthorized(
        context.request,
        context.options,
        "Missing bearer token",
      )
    }
    if (!isPersonPrincipal(context.auth)) {
      return forbidden(
        context.request,
        context.options,
        `Person admin token required for ${action}`,
      )
    }
    const users = yield* OuterUsersRepository
    const user = yield* users.loginOfPerson(context.auth.personId)
    if (user?.role !== "admin" || user.status !== "active") {
      return forbidden(
        context.request,
        context.options,
        `Admin token required for ${action}`,
      )
    }
    return null
  })
}

const managedSignupRefusal = Effect.gen(function* () {
  const managed = yield* Effect.serviceOption(ManagedPolicy)
  if (Option.isNone(managed)) return undefined
  const { policy } = yield* managed.value.forGateway
  return policy === null ? undefined : managedSelfSignupDenial(policy)
})

function signIn(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const signedIn = yield* auth
      .login(
        yield* decodeRequest(AuthLoginInputSchema)(
          yield* readJsonBody(request),
        ),
      )
      .pipe(
        Effect.provideServiceEffect(
          PasswordOnOtherComputers,
          passwordOnOtherComputers,
        ),
      )
    const computer = yield* (yield* LocalComputerIdentity).current()
    return ok(request, options, { ...signedIn, computer })
  })
}

function signUp(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const managed = yield* managedSignupRefusal
    if (managed !== undefined) return forbidden(request, options, managed)
    const body = yield* readJsonBody(request)
    return ok(
      request,
      options,
      yield* signUpUser(yield* decodeRequest(AuthSignupInputSchema)(body)),
    )
  })
}

function createFirstAdmin(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const originError = localTokenOriginError(request)
    if (originError) return forbidden(request, options, originError)
    const bootstrapError = localTokenAuthError({ ...input, auth: null })
    if (
      bootstrapError &&
      !(yield* acceptFirstAccountSetupCode(
        request.headers[FIRST_ACCOUNT_SETUP_CODE_HEADER],
      ))
    )
      return unauthorized(
        request,
        options,
        "Creating the first account needs the setup code shown where Outer started",
      )
    const created = yield* bootstrapAdmin(
      yield* decodeRequest(AuthBootstrapAdminInputSchema)(
        yield* readJsonBody(request),
      ),
    )
    yield* retireFirstAccountSetupCode
    return ok(request, options, created)
  })
}

export const authOperations = {
  "gatewayAuth.setup.get": (input) =>
    Effect.gen(function* () {
      const auth = yield* UsersAuthService
      return ok(input.request, input.options, yield* auth.getSetupStatus())
    }),
  "gatewayAuth.selfSignup.get": (input) =>
    Effect.gen(function* () {
      const auth = yield* UsersAuthService
      const denied = yield* requireAdmin(input, "gatewayAuth.selfSignup.get")
      if (denied) return denied
      const held = yield* auth.getSelfSignup()
      return ok(
        input.request,
        input.options,
        (yield* managedSignupRefusal) === undefined
          ? held
          : { selfSignup: { enabled: false } },
      )
    }),
  "gatewayAuth.selfSignup.set": (input) =>
    Effect.gen(function* () {
      const auth = yield* UsersAuthService
      const denied = yield* requireAdmin(input, "gatewayAuth.selfSignup.set")
      if (denied) return denied
      const body = yield* decodeRequest(SelfSignupUpdateInputSchema)(
        yield* readJsonBody(input.request),
      )
      const managed = yield* managedSignupRefusal
      if (body.enabled && managed !== undefined)
        return forbidden(input.request, input.options, managed)
      return ok(input.request, input.options, yield* auth.setSelfSignup(body))
    }),
  "gatewayAuth.invites.create": (input) =>
    Effect.gen(function* () {
      const { options, request } = input
      const auth = yield* UsersAuthService
      const denied = yield* requireAdmin(input, "gatewayAuth.invites.create")
      if (denied) return denied
      if (!input.auth)
        return unauthorized(request, options, "Missing bearer token")
      yield* decodeRequest(AccountInviteCreateInputSchema, {
        onExcessProperty: "error",
      })((yield* readJsonBody(request)) ?? {})
      const managed = yield* managedSignupRefusal
      if (managed !== undefined) return forbidden(request, options, managed)
      if (!(yield* auth.getSelfSignup()).selfSignup.enabled)
        return yield* new AuthRefused({
          code: "signup_closed",
          message: "This Outer isn't taking new accounts",
        })
      return ok(
        request,
        options,
        yield* createAccountInvite({ personId: input.auth.personId }),
      )
    }),
  "gatewayAuth.login": signIn,
  "gatewayAuth.signup": signUp,
  "gatewayAuth.setup.admin.create": createFirstAdmin,
  "gatewayAuth.logout": (input) =>
    Effect.gen(function* () {
      const { options, request } = input
      const auth = yield* UsersAuthService
      const token = getBearerToken(request.headers.authorization)
      if (!token) return unauthorized(request, options, "Missing bearer token")
      return ok(
        request,
        options,
        yield* auth.logout(
          yield* decodeRequest(AuthLogoutInputSchema)({ token }),
        ),
      )
    }),
} satisfies GatewayOperationHandlers
