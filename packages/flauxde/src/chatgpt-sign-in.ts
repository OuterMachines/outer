import { Clock, Deferred, Effect, Option, Ref, Result, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Base64Url from "effect/encoding/Base64Url"

export const SCRIPTED_SIGN_IN_ACCESS_SECONDS = 330

export const ScriptedSignInRefreshSchema = Schema.Struct({
  receivedAt: Schema.Number,
  account: Schema.String,
  outcome: Schema.Literals(["issued", "reused", "unknown", "dropped"]),
  held: Schema.Boolean,
})
export type ScriptedSignInRefresh = typeof ScriptedSignInRefreshSchema.Type

export const ScriptedSignInRefusalSchema = Schema.Struct({
  receivedAt: Schema.Number,
  path: Schema.String,
  reason: Schema.Literals(["expired", "told"]),
})
export type ScriptedSignInRefusal = typeof ScriptedSignInRefusalSchema.Type

export type ScriptedSignIn = {
  readonly refreshes: Effect.Effect<ReadonlyArray<ScriptedSignInRefresh>>
  readonly refusals: Effect.Effect<ReadonlyArray<ScriptedSignInRefusal>>
  readonly waiting: Effect.Effect<number>
  readonly hold: (enabled: boolean) => Effect.Effect<void>
  readonly honour: (grant: {
    readonly refreshToken: string
    readonly account: string
  }) => Effect.Effect<void>
  readonly refuseAccess: (count: number) => Effect.Effect<void>
  readonly signInAs: (account: string) => Effect.Effect<void>
  readonly refusedAccess: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<Option.Option<HttpServerResponse.HttpServerResponse>>
  readonly userCode: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  readonly deviceToken: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  readonly token: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
}

const AUTH_CLAIM = "https://api.openai.com/auth"
const SIGN_IN_MAX_BODY_BYTES = 1 * 1024 * 1024

const DeviceTokenRequestSchema = Schema.Struct({
  device_auth_id: Schema.String,
})
const RefreshRequestSchema = Schema.Struct({
  grant_type: Schema.Literal("refresh_token"),
  refresh_token: Schema.String,
})
const decodeDeviceToken = Schema.decodeUnknownOption(
  Schema.fromJsonString(DeviceTokenRequestSchema),
)
const decodeRefresh = Schema.decodeUnknownOption(
  Schema.fromJsonString(RefreshRequestSchema),
)
const decodeExpiry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ exp: Schema.Finite })),
)

function accessExpiry(authorization: string | undefined) {
  const [, payload] = (authorization ?? "").replace(/^Bearer /u, "").split(".")
  if (payload === undefined) return Option.none<number>()
  const text = Base64Url.decodeString(payload)
  return Result.isSuccess(text)
    ? Option.map(decodeExpiry(text.success), (claims) => claims.exp * 1000)
    : Option.none<number>()
}

function segment(value: Schema.Json) {
  return Base64Url.encode(JSON.stringify(value))
}

function refused(description: string) {
  return HttpServerResponse.jsonUnsafe(
    { error: "invalid_grant", error_description: description },
    { status: 400 },
  )
}

export const makeScriptedSignIn = Effect.gen(function* () {
  const recorded = yield* Ref.make<ReadonlyArray<ScriptedSignInRefresh>>([])
  const refusals = yield* Ref.make<ReadonlyArray<ScriptedSignInRefusal>>([])
  let refusing = 0
  const holding = yield* Ref.make<Deferred.Deferred<void> | null>(null)
  const devices = new Map<string, string>()
  const codes = new Map<string, string>()
  const grants = new Map<string, { readonly account: string; used: boolean }>()
  let sequence = 0
  let nextAccount: string | null = null
  const next = () => {
    sequence += 1
    return sequence
  }
  const issue = (account: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const number = next()
      const access = [
        segment({ alg: "none", typ: "JWT" }),
        segment({
          exp: Math.floor(now / 1000) + SCRIPTED_SIGN_IN_ACCESS_SECONDS,
          email: `${account}@scripted.test`,
          [AUTH_CLAIM]: { chatgpt_account_id: account },
        }),
        `scripted${number}`,
      ].join(".")
      const refresh = `rt-scripted-${number}`
      grants.set(refresh, { account, used: false })
      return HttpServerResponse.jsonUnsafe({
        access_token: access,
        id_token: access,
        refresh_token: refresh,
        expires_in: SCRIPTED_SIGN_IN_ACCESS_SECONDS,
      })
    })
  const note = (
    entry: Omit<ScriptedSignInRefresh, "receivedAt">,
    receivedAt: number,
  ) => Ref.update(recorded, (current) => [...current, { ...entry, receivedAt }])
  let waiting = 0
  const disconnected = (request: HttpServerRequest.HttpServerRequest) =>
    Effect.callback<"dropped">((resume) => {
      const signal =
        request.source instanceof Request ? request.source.signal : undefined
      if (signal === undefined) return
      const dropped = () => resume(Effect.succeed("dropped"))
      if (signal.aborted) return dropped()
      signal.addEventListener("abort", dropped, { once: true })
      return Effect.sync(() => signal.removeEventListener("abort", dropped))
    })
  const refresh = (
    request: HttpServerRequest.HttpServerRequest,
    refreshToken: string,
  ) =>
    Effect.gen(function* () {
      const receivedAt = yield* Clock.currentTimeMillis
      const initialGrant = grants.get(refreshToken)
      const initialAccount = initialGrant?.account ?? "unknown"
      const gate = yield* Ref.get(holding)
      const held = gate !== null
      if (gate !== null) {
        waiting += 1
        const answer = yield* Effect.raceFirst(
          Deferred.await(gate).pipe(Effect.as("released" as const)),
          disconnected(request),
        ).pipe(
          Effect.onInterrupt(() =>
            note(
              { account: initialAccount, outcome: "dropped", held },
              receivedAt,
            ),
          ),
          Effect.ensuring(Effect.sync(() => (waiting -= 1))),
        )
        if (answer === "dropped") {
          yield* note(
            { account: initialAccount, outcome: "dropped", held },
            receivedAt,
          )
          return HttpServerResponse.empty({ status: 499 })
        }
      }
      const grant = grants.get(refreshToken)
      const account = grant?.account ?? "unknown"
      if (grant === undefined) {
        yield* note({ account, outcome: "unknown", held }, receivedAt)
        return refused("The refresh token was never issued.")
      }
      if (grant.used) {
        yield* note({ account, outcome: "reused", held }, receivedAt)
        return refused("The refresh token was already used.")
      }
      grant.used = true
      yield* note({ account, outcome: "issued", held }, receivedAt)
      return yield* issue(grant.account)
    })
  return {
    refreshes: Ref.get(recorded),
    refusals: Ref.get(refusals),
    waiting: Effect.sync(() => waiting),
    honour: ({ refreshToken, account }) =>
      Effect.sync(() => {
        grants.set(refreshToken, { account, used: false })
      }),
    refuseAccess: (count) =>
      Effect.sync(() => {
        refusing = count
      }),
    signInAs: (account) =>
      Effect.sync(() => {
        nextAccount = account
      }),
    refusedAccess: (request) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const expiry = accessExpiry(request.headers.authorization)
        const reason =
          Option.isSome(expiry) && expiry.value <= now
            ? ("expired" as const)
            : refusing > 0
              ? ("told" as const)
              : null
        if (reason === null) return Option.none()
        if (reason === "told") refusing -= 1
        const path = new URL(request.url, "http://scripted").pathname
        yield* Ref.update(refusals, (current) => [
          ...current,
          { receivedAt: now, path, reason },
        ])
        return Option.some(
          HttpServerResponse.jsonUnsafe(
            {
              error: {
                code: "token_expired",
                message: "Provided authentication token is expired.",
              },
            },
            { status: 401 },
          ),
        )
      }),
    hold: (enabled) =>
      Effect.gen(function* () {
        if (enabled) {
          const fresh = yield* Deferred.make<void>()
          yield* Ref.update(holding, (current) => current ?? fresh)
          return
        }
        const previous = yield* Ref.getAndSet(holding, null)
        if (previous !== null) yield* Deferred.succeed(previous, undefined)
      }),
    userCode: () =>
      Effect.sync(() => {
        const number = next()
        const deviceAuthId = `device-scripted-${number}`
        devices.set(deviceAuthId, nextAccount ?? `account-${number}`)
        nextAccount = null
        return HttpServerResponse.jsonUnsafe({
          device_auth_id: deviceAuthId,
          user_code: `SCRIPTED-${number}`,
          interval: 1,
        })
      }),
    deviceToken: (request) =>
      request.text.pipe(
        Effect.provideService(
          HttpServerRequest.MaxBodySize,
          BigInt(SIGN_IN_MAX_BODY_BYTES),
        ),
        Effect.map((text) =>
          Option.flatMap(decodeDeviceToken(text), (body) =>
            Option.fromNullishOr(devices.get(body.device_auth_id)),
          ),
        ),
        Effect.map(
          Option.match({
            onNone: () =>
              HttpServerResponse.jsonUnsafe(
                { error: "expired_token" },
                { status: 400 },
              ),
            onSome: (account) => {
              const code = `code-scripted-${next()}`
              codes.set(code, account)
              return HttpServerResponse.jsonUnsafe({
                authorization_code: code,
                code_verifier: "scripted-verifier",
              })
            },
          }),
        ),
        Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 })),
      ),
    token: (request) =>
      request.text.pipe(
        Effect.provideService(
          HttpServerRequest.MaxBodySize,
          BigInt(SIGN_IN_MAX_BODY_BYTES),
        ),
        Effect.flatMap((text) => {
          const refreshing = decodeRefresh(text)
          if (Option.isSome(refreshing))
            return refresh(request, refreshing.value.refresh_token)
          const form = new URLSearchParams(text)
          const account = codes.get(form.get("code") ?? "")
          if (form.get("grant_type") !== "authorization_code" || !account)
            return Effect.succeed(refused("The authorization code is unknown."))
          codes.delete(form.get("code") ?? "")
          return issue(account)
        }),
        Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 })),
      ),
  } satisfies ScriptedSignIn
})
