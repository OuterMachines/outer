import {
  type OnboardingCommand,
  type OnboardingResult,
  onboardingContractUpdateMessage,
} from "@outer/client/onboarding-host"
import { OuterContractUpdateRequired } from "@outer/sdk/gate/client"
import { Cause, Effect, Schema } from "effect"

import { desktopShell } from "@/client-desktop-shell"
import { openedForThisComputersFirstAccount } from "@/client-first-account-marker"
import { webGatewayFetch } from "@/client-gateway-fetch"

export type WebCredentials = {
  readonly userId: string
  readonly password: string
}

const setupStatusPath = "/gateway/v1/auth/setup"
const setupAdminPath = "/gateway/v1/auth/setup/admin"
const signupPath = "/gateway/v1/auth/signup"
const logoutPath = "/gateway/v1/auth/logout"

const SetupStatusResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    setupRequired: Schema.Boolean,
    selfSignupEnabled: Schema.optional(Schema.Boolean),
  }),
})
const decodeSetupStatusResponse = Schema.decodeUnknownEffect(
  SetupStatusResponseSchema,
)

const failed = (message: string): OnboardingResult => ({
  kind: "failed",
  message,
})
const unreachable = failed("Outer could not reach its Gateway. Try again.")

const setupCodeHeader = "x-outer-setup-code"
const loopbackHostnames = new Set(["127.0.0.1", "localhost", "[::1]"])

const localDesktopShell = () =>
  document.documentElement.getAttribute("data-outer-platform") === "desktop" &&
  loopbackHostnames.has(globalThis.location.hostname) &&
  openedForThisComputersFirstAccount

const requestJson = (
  path: string,
  init: RequestInit,
  headers: Readonly<Record<string, string>> = {},
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await webGatewayFetch(path, {
        ...init,
        credentials: "include",
        redirect: "error",
        signal,
        headers: {
          ...headers,
          accept: "application/json",
          "content-type": "application/json",
        },
      })
      return {
        ok: response.ok,
        status: response.status,
        body: await response.json().catch(() => null),
      }
    },
    catch: (cause) =>
      cause instanceof OuterContractUpdateRequired
        ? cause
        : new Cause.UnknownError(cause),
  })

const webSetupStatus = requestJson(setupStatusPath, {
  method: "GET",
}).pipe(
  Effect.flatMap(({ body }) => decodeSetupStatusResponse(body)),
  Effect.map(({ data }) => data),
  Effect.catch((error) =>
    error instanceof OuterContractUpdateRequired
      ? Effect.fail(error)
      : Effect.succeed({
          setupRequired: false,
          selfSignupEnabled: false,
        }),
  ),
)

export const webSetupRequired = webSetupStatus.pipe(
  Effect.map((status) => status.setupRequired),
)

const updateRequired = (refusal: OuterContractUpdateRequired) =>
  failed(
    onboardingContractUpdateMessage({
      update: refusal.code,
      computer: globalThis.location.host,
    }),
  )

export const webContractUpdateCommand = (): Effect.Effect<OnboardingResult> =>
  webSetupRequired.pipe(
    Effect.andThen(
      Effect.sync(() => globalThis.location.reload()).pipe(
        Effect.andThen(Effect.never),
      ),
    ),
    Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
      Effect.succeed(updateRequired(refusal)),
    ),
  )

const pendingOuterConnection = Effect.suspend(() => {
  const shell = desktopShell()
  return shell === undefined
    ? Effect.succeed(null)
    : Effect.tryPromise(() => shell.outerConnectionStatus()).pipe(
        Effect.orElseSucceed(() => null),
      )
})

const suggestedOuterAddress = Effect.suspend(() => {
  const suggest = desktopShell()?.suggestedOuterAddress
  return suggest === undefined
    ? Effect.succeed(undefined)
    : Effect.tryPromise(() => suggest()).pipe(
        Effect.map((address) => address ?? undefined),
        Effect.orElseSucceed(() => undefined),
      )
})

const welcomeWith = (inviteCode: string | undefined) =>
  pendingOuterConnection.pipe(
    Effect.flatMap((pending) =>
      pending !== null
        ? Effect.succeed(pending)
        : Effect.all([webSetupStatus, suggestedOuterAddress]).pipe(
            Effect.map(
              ([
                { setupRequired, selfSignupEnabled = false },
                suggestedAddress,
              ]): OnboardingResult => ({
                kind: "welcome",
                setupRequired,
                setupCodeRequired: setupRequired && !localDesktopShell(),
                signupAllowed: !setupRequired && selfSignupEnabled,
                inviteRequired: !setupRequired && selfSignupEnabled,
                inviteCode: setupRequired ? undefined : inviteCode,
                address:
                  setupRequired && desktopShell() !== undefined
                    ? undefined
                    : globalThis.location.origin,
                otherOuterOffered:
                  !setupRequired && desktopShell() !== undefined,
                ...(suggestedAddress === undefined ? {} : { suggestedAddress }),
              }),
            ),
          ),
    ),
    Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
      Effect.succeed(updateRequired(refusal)),
    ),
  )

const welcome = welcomeWith(undefined)

const connectAnotherOuter = (
  input: Extract<OnboardingCommand, { readonly kind: "connect" }>,
): Effect.Effect<OnboardingResult> => {
  const shell = desktopShell()
  if (shell === undefined)
    return Effect.succeed(
      failed("This Outer has no account yet. Create one first."),
    )
  return Effect.tryPromise(() =>
    shell.connectOuter({
      kind: "sign-in",
      url: input.url,
      userId: input.userId,
      password: input.password,
    }),
  ).pipe(Effect.orElseSucceed(() => unreachable))
}

const joinWithCode = (
  input: Extract<OnboardingCommand, { readonly kind: "join" }>,
): Effect.Effect<OnboardingResult> => {
  const shell = desktopShell()
  if (shell === undefined)
    return Effect.succeed(
      failed(
        "Joining another computer needs the Outer desktop app on this computer.",
      ),
    )
  return Effect.tryPromise(() =>
    shell.connectOuter({
      kind: "join",
      address: input.address,
      code: input.code,
    }),
  ).pipe(Effect.orElseSucceed(() => unreachable))
}

export const makeWebFirstAccountCommand =
  (onCreated: (credentials: WebCredentials) => Effect.Effect<void>) =>
  (input: OnboardingCommand): Effect.Effect<OnboardingResult> => {
    switch (input.kind) {
      case "status":
        return welcome
      case "continue":
        return Effect.succeed({ kind: "ready" })
      case "connect":
        return connectAnotherOuter(input)
      case "join":
        return joinWithCode(input)
      case "signup":
        return Effect.succeed(
          failed("This Outer has no account yet. Create one first."),
        )
    }
    const credentials = { userId: input.userId, password: input.password }
    return requestJson(
      setupAdminPath,
      {
        method: "POST",
        body: JSON.stringify(credentials),
      },
      input.setupCode === undefined
        ? {}
        : { [setupCodeHeader]: input.setupCode },
    ).pipe(
      Effect.flatMap(({ ok, status }) =>
        ok
          ? onCreated(credentials).pipe(
              Effect.as<OnboardingResult>({ kind: "ready" }),
            )
          : Effect.succeed(
              failed(
                status === 401
                  ? "That setup code does not match the one shown where Outer started."
                  : "The account could not be created. Try again.",
              ),
            ),
      ),
      Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
        Effect.succeed(updateRequired(refusal)),
      ),
      Effect.orElseSucceed(() => unreachable),
    )
  }

const SignupRefusalSchema = Schema.Struct({ code: Schema.String })
const SignupTokenSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ token: Schema.String }),
})

const signupRefusalMessage = (body: unknown) => {
  const refusal = Schema.decodeUnknownOption(SignupRefusalSchema)(body)
  switch (refusal._tag === "Some" ? refusal.value.code : undefined) {
    case "invite_code_required":
      return "Creating an account here needs an invite. Ask this Outer’s admin for an invite link or code."
    case "invite_code_invalid":
      return "That invite code is not right. Check it, or ask this Outer’s admin for a new invite."
    case "invite_code_used":
      return "That invite was already used. Ask this Outer’s admin for a new one."
    case "invite_code_expired":
      return "That invite has expired. Ask this Outer’s admin for a new one."
    case "invite_code_spent":
      return "That invite stopped working after too many wrong tries. Ask this Outer’s admin for a new one."
    case "local_context_user_exists":
      return "That username is taken. Choose another one."
    default:
      return "The account could not be created. Try again."
  }
}

// Sign-up hands back an access token, but the browser signs in through its
// own session cookie, so the spare token is revoked rather than left live.
const revokeSignupToken = (body: unknown) =>
  Schema.decodeUnknownEffect(SignupTokenSchema)(body).pipe(
    Effect.flatMap(({ data }) =>
      requestJson(
        logoutPath,
        { method: "POST", body: "{}" },
        { authorization: `Bearer ${data.token}` },
      ),
    ),
    Effect.ignore,
  )

const signUp = (
  input: Extract<OnboardingCommand, { readonly kind: "signup" }>,
  signIn: (credentials: WebCredentials) => Effect.Effect<boolean>,
): Effect.Effect<OnboardingResult> => {
  const credentials = { userId: input.userId, password: input.password }
  return requestJson(signupPath, {
    method: "POST",
    body: JSON.stringify({
      ...credentials,
      ...(input.inviteCode === undefined
        ? {}
        : { inviteCode: input.inviteCode }),
    }),
  }).pipe(
    Effect.flatMap(({ ok, body }) =>
      ok
        ? revokeSignupToken(body).pipe(
            Effect.andThen(signIn(credentials)),
            Effect.map(
              (accepted): OnboardingResult =>
                accepted
                  ? { kind: "ready" }
                  : failed(
                      "Your account was created, but signing in did not work. Go back and choose Sign in.",
                    ),
            ),
          )
        : Effect.succeed(failed(signupRefusalMessage(body))),
    ),
    Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
      Effect.succeed(updateRequired(refusal)),
    ),
    Effect.orElseSucceed(() => unreachable),
  )
}

export const makeWebSignInCommand =
  (
    signIn: (credentials: WebCredentials) => Effect.Effect<boolean>,
    inviteCode?: string,
  ) =>
  (input: OnboardingCommand): Effect.Effect<OnboardingResult> => {
    switch (input.kind) {
      case "status":
        return welcomeWith(inviteCode)
      case "continue":
        return Effect.succeed({ kind: "ready" })
      case "create":
        return Effect.succeed(
          failed("This Outer already has an account. Connect to it instead."),
        )
      case "signup":
        return signUp(input, signIn)
      case "join":
        return Effect.succeed(
          failed("This Outer already has an account. Sign in to it instead."),
        )
      case "connect":
        if (input.url.trim() !== globalThis.location.origin)
          return connectAnotherOuter(input)
    }
    return signIn({ userId: input.userId, password: input.password }).pipe(
      Effect.map(
        (accepted): OnboardingResult =>
          accepted
            ? { kind: "ready" }
            : failed("That username and password did not match."),
      ),
    )
  }
