import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { Context, Effect, Layer, Schema, Semaphore, type Scope } from "effect"

import type {
  ClientGatewayFetch,
  ClientGatewayResponse,
} from "#internal/gateway-request"

export const MemberAccountSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  role: Schema.Literals(["admin", "member"]),
  access: Schema.Literals(["active", "revoked"]),
  you: Schema.Boolean,
  joinedAt: Schema.NullOr(Schema.String),
  lastActiveAt: Schema.NullOr(Schema.String),
  signIns: Schema.Int,
})
export type MemberAccount = typeof MemberAccountSchema.Type

export const MemberAccountsSchema = Schema.Struct({
  accounts: Schema.Array(MemberAccountSchema),
})
export type MemberAccounts = typeof MemberAccountsSchema.Type

export const MemberAccountChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("revoke"), userId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("restore"), userId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("remove"), userId: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("reset-password"),
    userId: Schema.String,
    password: Schema.String.check(Schema.isMinLength(1)),
  }),
])
export type MemberAccountChange = typeof MemberAccountChangeSchema.Type

export const OuterClientMemberAccountsUnavailable = Schema.TaggedStruct(
  "OuterClientMemberAccountsUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literal("member-accounts-unavailable"),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientMemberAccountsUnavailable =
  typeof OuterClientMemberAccountsUnavailable.Type

export const memberAccountsUnavailable =
  (): OuterClientMemberAccountsUnavailable => ({
    _tag: "OuterClientMemberAccountsUnavailable",
    version: 1,
    reason: "member-accounts-unavailable",
    redacted: true,
  })

export interface OuterClientMemberAccountsService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<MemberAccounts>
  }) => Effect.Effect<void, OuterClientMemberAccountsUnavailable, Scope.Scope>
  readonly change: (
    change: MemberAccountChange,
  ) => Effect.Effect<void, OuterClientMemberAccountsUnavailable>
  readonly refresh: Effect.Effect<void, OuterClientMemberAccountsUnavailable>
}

export class OuterClientMemberAccounts extends Context.Service<
  OuterClientMemberAccounts,
  OuterClientMemberAccountsService
>()("@outer/client/internal/OuterClientMemberAccounts") {}

const OuterMemberAccountsResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const MEMBER_ACCOUNTS_KEY = "member-accounts" as const

export const OuterMemberAccountsResource = Resource.define({
  id: "outer.member-accounts",
  input: OuterMemberAccountsResourceInputSchema,
  value: MemberAccountsSchema,
  failure: OuterClientMemberAccountsUnavailable,
  requires: [OuterClientMemberAccounts] as const,
  key: {
    codec: Schema.Literal(MEMBER_ACCOUNTS_KEY),
    select: () => MEMBER_ACCOUNTS_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterMemberAccountsResourceInputSchema.Type
    readonly key: typeof MEMBER_ACCOUNTS_KEY
    readonly publish: ResourceObserverPublisher<MemberAccounts>
  }): Effect.Effect<
    void,
    OuterClientMemberAccountsUnavailable,
    OuterClientMemberAccounts | Scope.Scope
  > =>
    Effect.gen(function* () {
      const accounts = yield* OuterClientMemberAccounts
      yield* accounts.observe({ publish: input.publish })
    }),
})

export const MemberAccountChangeAction = Action.define({
  id: "member-accounts.change",
  input: Schema.Struct({
    version: Schema.Literal(1),
    change: MemberAccountChangeSchema,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("member-account-change-failure"),
    reason: Schema.Literal("member-accounts-unavailable"),
    redacted: Schema.Literal(true),
  }),
  requires: [OuterClientMemberAccounts],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "That change could not be made. Please try again." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const accounts = yield* OuterClientMemberAccounts
      yield* accounts.change(input.change).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "member-account-change-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

export const MemberAccountsRefreshAction = Action.define({
  id: "member-accounts.refresh",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("member-accounts-refresh-failure"),
    reason: Schema.Literal("member-accounts-unavailable"),
    redacted: Schema.Literal(true),
  }),
  requires: [OuterClientMemberAccounts],
  concurrency: { policy: "drop-while-running" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "The member list could not be refreshed. Please try again.",
    }),
  },
  run: () =>
    Effect.gen(function* () {
      const accounts = yield* OuterClientMemberAccounts
      yield* accounts.refresh.pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "member-accounts-refresh-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

export const MemberAccountsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    kind: Schema.Literal("change"),
    change: MemberAccountChangeSchema,
  }),
])
export type MemberAccountsCommand = typeof MemberAccountsCommandSchema.Type

export const MemberAccountsResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    accounts: MemberAccountsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientMemberAccountsUnavailable,
  }),
])
export type MemberAccountsResult = typeof MemberAccountsResultSchema.Type

export const makeMemberAccountsLayer = (
  invoke: (command: MemberAccountsCommand) => Promise<MemberAccountsResult>,
) =>
  Layer.effect(
    OuterClientMemberAccounts,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<ResourceObserverPublisher<MemberAccounts>>()
      const publishAll = (accounts: MemberAccounts) =>
        Effect.forEach(subscribers, (subscriber) => subscriber.live(accounts), {
          discard: true,
        })
      const request = (command: MemberAccountsCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("60 seconds"),
          Effect.flatMap(
            Schema.decodeUnknownEffect(MemberAccountsResultSchema),
          ),
          Effect.mapError(() => memberAccountsUnavailable()),
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result.accounts)
              : Effect.fail(result.failure),
          ),
        )
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                yield* publish.initial(yield* request({ kind: "read" }))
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
        change: (change) =>
          semaphore.withPermit(
            request({ kind: "change", change }).pipe(
              Effect.flatMap(publishAll),
            ),
          ),
        refresh: semaphore.withPermit(
          request({ kind: "read" }).pipe(Effect.flatMap(publishAll)),
        ),
      }
    }),
  )

const usersPath = "/gateway/v1/internal/users"

const GatewayUserRowSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["admin", "member"]),
  status: Schema.Literals(["active", "paused", "deleted"]),
  createdAt: Schema.optional(Schema.String),
})

const UsersResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ users: Schema.Array(GatewayUserRowSchema) }),
})

const CurrentUserResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ user: GatewayUserRowSchema }),
})

const SignInsResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    tokens: Schema.Array(
      Schema.Struct({
        status: Schema.Literals(["active", "revoked"]),
        lastUsedAt: Schema.NullOr(Schema.String),
      }),
    ),
  }),
})

const accountPath = (userId: string) =>
  `${usersPath}/${encodeURIComponent(userId)}`

export const makeMemberAccountsGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const send = (
    request: Parameters<ClientGatewayFetch>[0],
  ): Effect.Effect<
    ClientGatewayResponse,
    OuterClientMemberAccountsUnavailable
  > =>
    Effect.tryPromise((signal) => input.request({ ...request, signal })).pipe(
      Effect.mapError(() => memberAccountsUnavailable()),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response)
          : Effect.fail(memberAccountsUnavailable()),
      ),
    )

  const bodyAs =
    <A, I>(schema: Schema.Codec<A, I>) =>
    (response: ClientGatewayResponse) =>
      Schema.decodeUnknownEffect(schema)(response.body)

  const read = Effect.gen(function* () {
    const listed = yield* send({ method: "GET", path: usersPath }).pipe(
      Effect.flatMap(bodyAs(UsersResponseSchema)),
    )
    const current = yield* send({
      method: "GET",
      path: `${usersPath}/me`,
    }).pipe(Effect.flatMap(bodyAs(CurrentUserResponseSchema)))
    const accounts = yield* Effect.forEach(
      listed.data.users,
      (user) =>
        Effect.gen(function* () {
          const { data } = yield* send({
            method: "GET",
            path: `${accountPath(user.id)}/auth/tokens`,
          }).pipe(Effect.flatMap(bodyAs(SignInsResponseSchema)))
          const used = data.tokens.flatMap(({ lastUsedAt }) =>
            lastUsedAt === null ? [] : [lastUsedAt],
          )
          return {
            id: user.id,
            role: user.role,
            access:
              user.status === "active"
                ? ("active" as const)
                : ("revoked" as const),
            you: user.id === current.data.user.id,
            joinedAt: user.createdAt ?? null,
            lastActiveAt: used.toSorted().at(-1) ?? null,
            signIns: data.tokens.filter(({ status }) => status === "active")
              .length,
          }
        }),
      { concurrency: 4 },
    )
    return { accounts }
  })

  const changeRequest = (
    value: MemberAccountChange,
  ): Parameters<ClientGatewayFetch>[0] =>
    value.kind === "remove"
      ? { method: "DELETE", path: accountPath(value.userId) }
      : value.kind === "reset-password"
        ? {
            method: "POST",
            path: `${accountPath(value.userId)}/auth/password`,
            body: { password: value.password },
          }
        : {
            method: "POST",
            path: `${accountPath(value.userId)}/${value.kind === "revoke" ? "pause" : "resume"}`,
            body: {},
          }

  return (value: MemberAccountsCommand): Effect.Effect<MemberAccountsResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        MemberAccountsCommandSchema,
        { onExcessProperty: "error" },
      )(value)
      if (command.kind === "change") yield* send(changeRequest(command.change))
      return { kind: "success" as const, accounts: yield* read }
    }).pipe(
      Effect.timeout("55 seconds"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: memberAccountsUnavailable(),
        }),
      ),
    )
}
