import {
  olderGatewayRevision,
  requestAtRevision,
  responseFromRevision,
  verifyApiGateway,
} from "@outer/api-client"
import { canonicalGatewayOrigin } from "@outer/api-client/configuration"
import {
  loginFiles,
  removeLogin,
  selectedProfile,
  writeLogin,
} from "@outer/api-client/profiles"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  CONTRACT_REVISION,
  CONTRACT_REVISION_HEADER,
} from "@outer/gate/contracts/contract-revision"
import { Clock, Effect, Option, Redacted, Schema, Stdio, Stream } from "effect"
import { Prompt } from "effect/cli"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http"
import { localGateways } from "#cli/gateways"
import {
  cliError,
  gatewayUnreachable,
  interactive,
  NO_GATEWAY,
  writeErr,
  writeJson,
  writeOut,
} from "#cli/output"
import { loadSession, recordCall } from "#cli/session"
import {
  API_CLIENT_MAX_RESPONSE_BYTES,
  CLIENT_CONNECTION_SCHEMA_VERSION,
} from "@outer/api-client/contracts"
import * as Crypto from "@outer/utils/crypto"

type CliEnvironment = Readonly<Record<string, string | undefined>>

const LoginAnswerSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    token: Schema.NonEmptyString,
    user: Schema.Struct({
      id: Schema.NonEmptyString,
      contextIdentity: ContextIdentityRefSchema,
    }),
    tokenInfo: Schema.Struct({
      expiresAt: Schema.NullOr(Schema.String),
    }),
    computer: Schema.optional(
      Schema.Struct({ computerId: Schema.NonEmptyString }),
    ),
  }),
})

const RefusalSchema = Schema.Struct({
  data: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(2048),
    ),
  }),
})

const MAX_STDIN_PASSWORD_BYTES = 4_096
const LOGIN_REQUEST_TIMEOUT_MS = 20_000
const LOGOUT_REQUEST_TIMEOUT_MS = 5_000

type ByteChunks = {
  size: number
  readonly chunks: Array<Uint8Array>
}

function emptyChunks(): ByteChunks {
  return { size: 0, chunks: [] }
}

const readPasswordFromStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const state = yield* stdio.stdin.pipe(
    Stream.takeUntil((chunk) => chunk.includes(0x0a)),
    Stream.runFoldEffect(emptyChunks, (acc, chunk) => {
      const newline = chunk.indexOf(0x0a)
      const slice = newline >= 0 ? chunk.subarray(0, newline) : chunk
      const nextSize = acc.size + slice.byteLength
      if (nextSize > MAX_STDIN_PASSWORD_BYTES)
        return Effect.fail(
          cliError(
            "invalid_arguments",
            `Password on stdin exceeds ${String(MAX_STDIN_PASSWORD_BYTES)} bytes.`,
          ),
        )
      acc.chunks.push(slice)
      acc.size = nextSize
      return Effect.succeed(acc)
    }),
  )
  const bytes = new Uint8Array(state.size)
  let offset = 0
  for (const chunk of state.chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  const password = new TextDecoder().decode(bytes).replace(/\r$/u, "")
  if (password === "")
    return yield* cliError("invalid_arguments", "No password arrived on stdin.")
  return password
})

function readBoundedJson(response: HttpClientResponse.HttpClientResponse) {
  return response.stream.pipe(
    Stream.runFoldEffect(emptyChunks, (state, chunk) => {
      const nextSize = state.size + chunk.byteLength
      if (nextSize > API_CLIENT_MAX_RESPONSE_BYTES)
        return Effect.fail(new Error("response_too_large"))
      state.chunks.push(chunk)
      state.size = nextSize
      return Effect.succeed(state)
    }),
    Effect.flatMap((state) => {
      const bytes = new Uint8Array(state.size)
      let offset = 0
      for (const chunk of state.chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
        new TextDecoder().decode(bytes),
      )
    }),
    Effect.orElseSucceed(() => null),
  )
}

function postJson(
  url: string,
  body: Schema.Json,
  token?: string,
  timeoutMs: number = LOGIN_REQUEST_TIMEOUT_MS,
) {
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const route = { method: "POST", pathname: new URL(url).pathname }
    const send = (revision: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const request = HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeader(
              CONTRACT_REVISION_HEADER,
              String(revision),
            ),
            HttpClientRequest.bodyJsonUnsafe(
              revision === CONTRACT_REVISION
                ? body
                : requestAtRevision({ ...route, body, revision }),
            ),
          )
          const response = yield* client
            .execute(
              token === undefined
                ? request
                : HttpClientRequest.setHeader(
                    request,
                    "authorization",
                    `Bearer ${token}`,
                  ),
            )
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, {
                redirect: "error",
                credentials: "omit",
              }),
            )
          const json: unknown = yield* readBoundedJson(response)
          return { status: response.status, json }
        }),
      ).pipe(
        Effect.timeoutOption(timeoutMs),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new Error("request_timed_out")),
            onSome: Effect.succeed,
          }),
        ),
      )
    const asked = yield* send(CONTRACT_REVISION)
    const older = olderGatewayRevision({
      status: asked.status,
      body: asked.json,
    })
    if (Option.isNone(older)) return asked
    const answered = yield* send(older.value)
    return {
      status: answered.status,
      json: responseFromRevision({
        ...route,
        body: answered.json,
        revision: older.value,
      }),
    }
  })
}

function discardSession(origin: string, token: string) {
  return postJson(
    `${origin}/gateway/v1/auth/logout`,
    {},
    token,
    LOGOUT_REQUEST_TIMEOUT_MS,
  ).pipe(
    Effect.asVoid,
    Effect.orElseSucceed(() => undefined),
  )
}

export function login(input: {
  readonly profile: string | undefined
  readonly gateway: string | undefined
  readonly user: string | undefined
  readonly json: boolean
  readonly report: string | undefined
  readonly environment: CliEnvironment
}) {
  return Effect.gen(function* () {
    const profile = yield* selectedProfile(input.profile, input.environment)
    const gateways = yield* localGateways(input.environment)
    const wanted =
      input.gateway === undefined
        ? undefined
        : yield* canonicalGatewayOrigin(input.gateway).pipe(
            Effect.mapError(() =>
              cliError(
                "invalid_arguments",
                "--gateway must be an https address, or an http address on this computer.",
              ),
            ),
          )
    const localGateway =
      wanted === undefined
        ? gateways[0]
        : gateways.find((found) => new URL(found.url).origin === wanted.origin)
    const origin =
      localGateway === undefined
        ? wanted?.origin
        : new URL(localGateway.url).origin
    if (origin === undefined) return yield* cliError("no_gateway", NO_GATEWAY)
    if (localGateway === undefined && wanted?.local === true)
      return yield* cliError(
        "no_gateway",
        `No Outer Gateway on this computer answers at ${origin}.`,
      )
    const prompting = yield* interactive
    const userId =
      input.user ??
      (prompting
        ? yield* Prompt.run(Prompt.String({ message: "Username" }))
        : undefined)
    if (userId === undefined || userId.trim() === "")
      return yield* cliError(
        "invalid_arguments",
        "Give --user when the password comes on stdin.",
      )
    const password = prompting
      ? Redacted.value(
          yield* Prompt.run(Prompt.Password({ message: "Password" })),
        )
      : yield* readPasswordFromStdin
    const startedAt = yield* Clock.currentTimeMillis
    const answer = yield* postJson(`${origin}/gateway/v1/auth/login`, {
      userId: userId.trim(),
      password,
    }).pipe(
      Effect.mapError(() => cliError("no_gateway", gatewayUnreachable(origin))),
    )
    yield* recordCall(input.report, {
      operation: "gatewayAuth.login",
      startedAt,
      ok: answer.status === 200,
      status: answer.status,
      code: null,
    })
    if (answer.status === 401 || answer.status === 403)
      return yield* cliError("not_signed_in", "Wrong username or password.")
    const signedIn = Schema.decodeUnknownOption(LoginAnswerSchema)(answer.json)
    if (answer.status !== 200 || Option.isNone(signedIn))
      return yield* cliError(
        "failed",
        Option.match(Schema.decodeUnknownOption(RefusalSchema)(answer.json), {
          onNone: () => `Signing in failed (HTTP ${answer.status}).`,
          onSome: (refusal) => `Signing in failed: ${refusal.data.message}`,
        }),
      )
    const token = signedIn.value.data.token
    const computerId =
      localGateway?.computerId ?? signedIn.value.data.computer?.computerId
    if (computerId === undefined) {
      yield* discardSession(origin, token)
      return yield* cliError(
        "failed",
        `The Gateway at ${origin} runs an Outer too old to sign in to from another computer. Update Outer there first.`,
      )
    }
    const audience = {
      gatewayUrl: origin,
      gatewayContext: signedIn.value.data.user.contextIdentity,
      entryComputer: { computerId },
    }
    const files = yield* loginFiles({ profile, environment: input.environment })
    const connection = { ...audience, minimumLocationGeneration: 1 }
    if (localGateway === undefined)
      yield* verifyApiGateway(
        {
          ...connection,
          schemaVersion: CLIENT_CONNECTION_SCHEMA_VERSION,
          credentialFile: files.credential,
        },
        `outer-login:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
      ).pipe(
        Effect.tapError(() => discardSession(origin, token)),
        Effect.mapError(() =>
          cliError(
            "no_gateway",
            `The Gateway at ${origin} did not prove its identity, so the login was not saved.`,
          ),
        ),
      )
    yield* writeLogin({
      files,
      connection,
      credential: {
        ...audience,
        kind: "computer_local_owner_session",
        token,
        userId: signedIn.value.data.user.id,
        expiresAt: signedIn.value.data.tokenInfo.expiresAt,
      },
    })
    if (input.json)
      return yield* writeJson({
        signedIn: true,
        user: signedIn.value.data.user.id,
        gateway: origin,
        profile: profile ?? null,
      })
    return yield* writeOut(
      `Signed in as ${signedIn.value.data.user.id} at ${origin}${profile === undefined ? "" : ` (profile ${profile})`}.`,
    )
  })
}

export function logout(input: {
  readonly profile: string | undefined
  readonly json: boolean
  readonly report: string | undefined
  readonly environment: CliEnvironment
}) {
  return Effect.gen(function* () {
    const profile = yield* selectedProfile(input.profile, input.environment)
    const files = yield* loginFiles({ profile, environment: input.environment })
    const session = yield* loadSession({
      options: { profile, gateway: undefined, report: input.report },
      environment: input.environment,
    }).pipe(Effect.option)
    let signedOutAtGateway = false
    if (Option.isSome(session) && session.value.token !== undefined) {
      const { connection, credential, token } = session.value
      const audience = yield* canonicalGatewayOrigin(
        credential.gatewayUrl,
      ).pipe(Effect.option)
      const now = yield* Clock.currentTimeMillis
      const unexpired =
        credential.kind === "computer_local_owner_session"
          ? credential.expiresAt === null ||
            Date.parse(credential.expiresAt) > now
          : credential.kind === "fleet_device"
            ? Date.parse(credential.session.payload.expiresAt) > now
            : false
      const audienceMatches =
        !connection.broker &&
        Option.isSome(audience) &&
        audience.value.origin === connection.gatewayUrl &&
        credential.gatewayContext.contextIdentityId ===
          connection.gatewayContext.contextIdentityId &&
        credential.entryComputer.computerId ===
          connection.entryComputer.computerId &&
        unexpired
      const verified = audienceMatches
        ? yield* verifyApiGateway(
            connection,
            `outer-logout:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
          ).pipe(
            Effect.timeoutOption(LOGOUT_REQUEST_TIMEOUT_MS),
            Effect.map(Option.isSome),
            Effect.orElseSucceed(() => false),
          )
        : false
      const startedAt = yield* Clock.currentTimeMillis
      const answer = verified
        ? yield* postJson(
            `${connection.gatewayUrl}/gateway/v1/auth/logout`,
            {},
            token,
            LOGOUT_REQUEST_TIMEOUT_MS,
          ).pipe(Effect.option)
        : Option.none()
      signedOutAtGateway = Option.isSome(answer) && answer.value.status === 200
      yield* recordCall(input.report, {
        operation: "gatewayAuth.logout",
        startedAt,
        ok: signedOutAtGateway,
        status: Option.isSome(answer) ? answer.value.status : null,
        code: null,
      })
    }
    yield* removeLogin(files)
    if (input.json)
      return yield* writeJson({ signedOut: true, signedOutAtGateway })
    if (Option.isSome(session) && !signedOutAtGateway)
      yield* writeErr(
        "The Gateway could not be reached, so the session stays valid there until it expires.",
      )
    return yield* writeOut("Signed out.")
  })
}
