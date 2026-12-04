import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { Context, Effect, Layer, Schema, Semaphore, type Scope } from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"

/**
 * Whether people may create their own account on this Outer. Only an admin
 * reads or changes it, so a member sees `not-admin` and no setting.
 */
export const SignupPolicySchema = Schema.Union([
  Schema.Struct({ access: Schema.Literal("admin"), enabled: Schema.Boolean }),
  Schema.Struct({ access: Schema.Literal("not-admin") }),
])
export type SignupPolicy = typeof SignupPolicySchema.Type

export const AccountInviteSchema = Schema.Struct({
  code: Schema.String.check(Schema.isMinLength(1)),
  expiresAt: Schema.String.check(Schema.isMinLength(1)),
})
export type AccountInvite = typeof AccountInviteSchema.Type

export const OuterClientSignupPolicyUnavailable = Schema.TaggedStruct(
  "OuterClientSignupPolicyUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["signup-policy-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientSignupPolicyUnavailable =
  typeof OuterClientSignupPolicyUnavailable.Type

export const signupPolicyUnavailable =
  (): OuterClientSignupPolicyUnavailable => ({
    _tag: "OuterClientSignupPolicyUnavailable",
    version: 1,
    reason: "signup-policy-unavailable",
    redacted: true,
  })

export interface OuterClientSignupPolicyService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<SignupPolicy>
  }) => Effect.Effect<void, OuterClientSignupPolicyUnavailable, Scope.Scope>
  readonly setEnabled: (input: {
    readonly enabled: boolean
  }) => Effect.Effect<void, OuterClientSignupPolicyUnavailable>
  readonly createInvite: () => Effect.Effect<
    AccountInvite,
    OuterClientSignupPolicyUnavailable
  >
}

export class OuterClientSignupPolicy extends Context.Service<
  OuterClientSignupPolicy,
  OuterClientSignupPolicyService
>()("@outer/client/internal/OuterClientSignupPolicy") {}

export const OuterSignupPolicyResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const SIGNUP_POLICY_KEY = "signup-policy" as const

export const OuterSignupPolicyResource = Resource.define({
  id: "outer.signup-policy",
  input: OuterSignupPolicyResourceInputSchema,
  value: SignupPolicySchema,
  failure: OuterClientSignupPolicyUnavailable,
  requires: [OuterClientSignupPolicy] as const,
  key: {
    codec: Schema.Literal(SIGNUP_POLICY_KEY),
    select: () => SIGNUP_POLICY_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterSignupPolicyResourceInputSchema.Type
    readonly key: typeof SIGNUP_POLICY_KEY
    readonly publish: ResourceObserverPublisher<SignupPolicy>
  }): Effect.Effect<
    void,
    OuterClientSignupPolicyUnavailable,
    OuterClientSignupPolicy | Scope.Scope
  > =>
    Effect.gen(function* () {
      const policy = yield* OuterClientSignupPolicy
      yield* policy.observe({ publish: input.publish })
    }),
})

const SignupPolicySetInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
})
const SignupPolicySetSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const SignupPolicySetFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("signup-policy-set-failure"),
  reason: Schema.Literals(["signup-policy-unavailable"]),
  redacted: Schema.Literal(true),
})

export const SignupPolicySetAction = Action.define({
  id: "signup-policy.set",
  input: SignupPolicySetInputSchema,
  success: SignupPolicySetSuccessSchema,
  failure: SignupPolicySetFailureSchema,
  requires: [OuterClientSignupPolicy],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The sign-up setting could not be saved." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const policy = yield* OuterClientSignupPolicy
      yield* policy.setEnabled({ enabled: input.enabled }).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "signup-policy-set-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const AccountInviteCreateInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AccountInviteCreateSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  invite: AccountInviteSchema,
})
const AccountInviteCreateFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("account-invite-create-failure"),
  reason: Schema.Literals(["signup-policy-unavailable"]),
  redacted: Schema.Literal(true),
})

export const AccountInviteCreateAction = Action.define({
  id: "account-invite.create",
  input: AccountInviteCreateInputSchema,
  success: AccountInviteCreateSuccessSchema,
  failure: AccountInviteCreateFailureSchema,
  requires: [OuterClientSignupPolicy],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The invite could not be made. Try again." }),
  },
  run: () =>
    Effect.gen(function* () {
      const policy = yield* OuterClientSignupPolicy
      const invite = yield* policy.createInvite().pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "account-invite-create-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const, invite }
    }),
})

export const SignupPolicyCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({ kind: Schema.Literal("set"), enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("invite") }),
])
export type SignupPolicyCommand = typeof SignupPolicyCommandSchema.Type
export const SignupPolicyResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    policy: SignupPolicySchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("invited"),
    invite: AccountInviteSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientSignupPolicyUnavailable,
  }),
])
export type SignupPolicyResult = typeof SignupPolicyResultSchema.Type

export const makeSignupPolicyLayer = (
  invoke: (command: SignupPolicyCommand) => Promise<SignupPolicyResult>,
) =>
  Layer.effect(
    OuterClientSignupPolicy,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<ResourceObserverPublisher<SignupPolicy>>()
      const send = (command: SignupPolicyCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("30 seconds"),
          Effect.flatMap(Schema.decodeUnknownEffect(SignupPolicyResultSchema)),
          Effect.mapError(() => signupPolicyUnavailable()),
        )
      const request = (command: SignupPolicyCommand) =>
        send(command).pipe(
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result.policy)
              : Effect.fail(
                  result.kind === "failed"
                    ? result.failure
                    : signupPolicyUnavailable(),
                ),
          ),
        )
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const policy = yield* request({ kind: "read" })
                yield* publish.initial(policy)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            yield* Effect.never
          }),
        createInvite: () =>
          send({ kind: "invite" }).pipe(
            Effect.flatMap((result) =>
              result.kind === "invited"
                ? Effect.succeed(result.invite)
                : Effect.fail(
                    result.kind === "failed"
                      ? result.failure
                      : signupPolicyUnavailable(),
                  ),
            ),
          ),
        setEnabled: ({ enabled }) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              const policy = yield* request({ kind: "set", enabled })
              yield* Effect.forEach(
                subscribers,
                (subscriber) => subscriber.live(policy),
                { discard: true },
              )
            }),
          ),
      }
    }),
  )

const selfSignupPath = "/gateway/v1/auth/self-signup"
const invitesPath = "/gateway/v1/auth/invites"

const InviteResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: AccountInviteSchema,
})

const SelfSignupResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    selfSignup: Schema.Struct({ enabled: Schema.Boolean }),
  }),
})

export const makeSignupPolicyGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (value: SignupPolicyCommand): Effect.Effect<SignupPolicyResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        SignupPolicyCommandSchema,
        { onExcessProperty: "error" },
      )(value)
      if (command.kind === "invite") {
        const response = yield* Effect.tryPromise((signal) =>
          input.request({
            method: "POST",
            path: invitesPath,
            body: {},
            signal,
          }),
        )
        if (response.status < 200 || response.status >= 300)
          return yield* Effect.fail(signupPolicyUnavailable())
        const result = yield* Schema.decodeUnknownEffect(InviteResponseSchema)(
          response.body,
        )
        return {
          kind: "invited" as const,
          invite: { code: result.data.code, expiresAt: result.data.expiresAt },
        }
      }
      const response = yield* Effect.tryPromise((signal) =>
        input.request(
          command.kind === "set"
            ? {
                method: "POST",
                path: selfSignupPath,
                body: { enabled: command.enabled },
                signal,
              }
            : { method: "GET", path: selfSignupPath, signal },
        ),
      )
      if (response.status === 403 && command.kind === "read")
        return {
          kind: "success" as const,
          policy: { access: "not-admin" as const },
        }
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(signupPolicyUnavailable())
      const result = yield* Schema.decodeUnknownEffect(
        SelfSignupResponseSchema,
      )(response.body)
      return {
        kind: "success" as const,
        policy: {
          access: "admin" as const,
          enabled: result.data.selfSignup.enabled,
        },
      }
    }).pipe(
      Effect.timeout("25 seconds"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: signupPolicyUnavailable(),
        }),
      ),
    )
